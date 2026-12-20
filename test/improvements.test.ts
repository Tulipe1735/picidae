import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { initProject, loadConfig, runCli, runDoctor } from '../src/cli.ts'
import { findChromeExecutable } from '../src/executor.ts'
import { modelClient, object, str } from '../src/model.ts'
import { findRustNativeBinary, nativePlatform } from '../src/native.ts'
import { assertValidConfig, assertValidPlan } from '../src/schemas.ts'
import { repository } from '../src/source.ts'

test('CLI rejects invalid flags per subcommand and supports peck doctor', async () => {
  await assert.rejects(() => runCli(['init', '--widths', '480']), /Unknown option/)
  await assert.rejects(() => runCli(['report', '--generate']), /Unknown option/)
  const doc = runDoctor()
  assert.equal(typeof doc.ok, 'boolean')
  assert.equal(doc.checks.node.ok, true)
  assert.equal(doc.checks.git.ok, true)
  assert.equal(typeof findChromeExecutable, 'function')
})

test('schemas validate plan.json and picidae.config.json cleanly', () => {
  assertValidPlan({
    version: 1,
    intent: 'Click submit',
    cases: [
      {
        scenario: 'submit',
        path: '/',
        steps: [{ op: 'click', target: 'Submit' }],
        checks: [{ kind: 'appears', target: '', expected: 'OK' }],
      },
    ],
  })
  assert.throws(() => assertValidPlan({ version: 2, intent: 'x', cases: [] }), /Invalid or empty plan/)
  assertValidConfig({ target: 'web', privacy: 'local-only', desktop: { platform: 'x11', routing: 'tiered' } })
  assertValidConfig({ target: 'desktop', desktop: { platform: 'macos', routing: 'semantic' } })
  assert.throws(() => assertValidConfig({ desktop: { platform: 'darwin' } }), /Invalid picidae config/)
  assert.throws(() => assertValidConfig({ target: 'mobile' }), /Invalid picidae config/)

  const dir = mkdtempSync(join(tmpdir(), 'picidae-cfg-'))
  try {
    initProject(dir)
    assert.equal(loadConfig(dir).desktop?.platform, nativePlatform())
    writeFileSync(join(dir, 'picidae.config.json'), JSON.stringify({ target: 'invalid' }))
    assert.throws(() => loadConfig(dir), /Invalid picidae config/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('source repository resolves tsconfig.json paths aliases and exposes shared inventory', () => {
  const dir = mkdtempSync(join(tmpdir(), 'picidae-ts-paths-'))
  try {
    execFileSync('git', ['init', '-q'], { cwd: dir })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir })
    mkdirSync(join(dir, 'src/app/checkout'), { recursive: true })
    mkdirSync(join(dir, 'src/custom/widgets'), { recursive: true })
    writeFileSync(
      join(dir, 'tsconfig.json'),
      `{
        // comment allowed in tsconfig
        "compilerOptions": {
          "baseUrl": ".",
          "paths": {
            "$widgets/*": ["src/custom/widgets/*"]
          }
        }
      }`,
    )
    writeFileSync(
      join(dir, 'src/custom/widgets/PayButton.tsx'),
      `export function PayButton() { return <button id="pay-now">Pay Now</button> }\n`,
    )
    writeFileSync(
      join(dir, 'src/app/checkout/page.tsx'),
      `import { PayButton } from '$widgets/PayButton'\nexport default function Page() { return <PayButton /> }\n`,
    )
    execFileSync('git', ['add', '.'], { cwd: dir })
    execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: dir })

    const repo = repository(dir)
    const bindings = repo.bindings('src/app/checkout/page.tsx')
    assert.ok(bindings.some(b => b.text.includes('/checkout')))
    assert.ok(bindings.some(b => b.text.includes('pay-now') && b.file === 'src/custom/widgets/PayButton.tsx'))

    const inv = repo.inventory()
    assert.equal(inv.routes.get('/checkout'), 'src/app/checkout/page.tsx')
    assert.ok(inv.controls.some(c => c.target === '#pay-now' && c.kind === 'action'))
    assert.ok(inv.controls.some(c => c.target === 'Pay Now' && c.kind === 'action'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('modelClient supports OpenAI strict json_schema, configurable limits, and usage telemetry', async t => {
  let seenBody: any = null
  const usageEvents: Array<{ inputTokens: number; outputTokens: number; elapsedMs: number }> = []
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init: any) => {
    seenBody = JSON.parse(init.body)
    return Response.json({
      choices: [{ message: { content: JSON.stringify({ answer: 'ok' }) } }],
      usage: { prompt_tokens: 120, completion_tokens: 15 },
    })
  })
  const call = modelClient({
    model: 'gpt-test',
    provider: 'openai',
    endpoint: 'http://127.0.0.1:4000/v1',
    structuredOutputs: 'json_schema',
    onUsage: e => usageEvents.push(e),
  })
  const schema = object({ answer: str })
  const raw = await call('sys', { q: 1 }, schema)
  assert.equal(raw, '{"answer":"ok"}')
  assert.equal(seenBody.response_format.type, 'json_schema')
  assert.equal(seenBody.response_format.json_schema.strict, true)
  assert.deepEqual(seenBody.response_format.json_schema.schema, schema)
  assert.equal(call.usage?.calls, 1)
  assert.equal(call.usage?.inputTokens, 120)
  assert.equal(call.usage?.outputTokens, 15)
  assert.equal(usageEvents.length, 1)
})

test('Rust native binary discovery and capabilities contract', () => {
  if (process.platform === 'darwin') {
    const macBin = findRustNativeBinary('macos')
    if (macBin) {
      const caps = JSON.parse(execFileSync(macBin, ['capabilities'], { encoding: 'utf8' }))
      assert.equal(caps.os, 'macos')
      assert.deepEqual(caps.platforms, ['macos'])
      assert.equal(caps.semantic, true)
      assert.equal(typeof caps.accessibility, 'boolean')
      assert.equal(caps.overlay, false)
      assert.equal(runDoctor().checks.nativeRust.ok, caps.accessibility)
    }
  }
  const linuxBin = findRustNativeBinary('x11')
  if (linuxBin && process.platform === 'linux') {
    const caps = JSON.parse(execFileSync(linuxBin, ['capabilities'], { encoding: 'utf8' }))
    assert.equal(caps.os, 'linux')
    assert.deepEqual(caps.platforms, ['x11'])
    assert.equal(typeof caps.version, 'string')
  }
  const winBin = findRustNativeBinary('win32')
  if (winBin && (process.platform === 'win32' || !process.env.PICIDAE_NATIVE_BIN)) {
    const res = spawnSync(winBin, ['capabilities'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 5000,
    })
    if (res.status === 0) {
      const caps = JSON.parse(res.stdout)
      assert.equal(caps.os, 'windows')
      assert.deepEqual(caps.platforms, ['win32'])
      assert.equal(caps.overlay, true)
    }
  }
})

test('desktop CLI stops on AX uncertainty or takeover and never replays a partial plan', {
  skip: process.platform === 'win32',
}, t => {
  const dir = mkdtempSync(join(tmpdir(), 'picidae-ax-worker-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const worker = join(dir, 'native.mjs')
  writeFileSync(
    worker,
    `#!/usr/bin/env node
import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
const mode = process.argv[process.argv.indexOf('--title') + 1]
for await (const line of createInterface({ input: process.stdin })) {
  const {command, op} = JSON.parse(line)
  appendFileSync(process.env.LOG, (op ?? command) + '\\n')
  let result = {hasA11y:true, fields:{}, text:'Waiting'}
  if (op === 'fill') result = {decision:'dispatched', track:'ax', delivery:mode === 'unknown' ? 'uncertain' : undefined}
  if (op === 'click') result = mode === 'takeover'
    ? {interrupted:'User takeover'}
    : {decision:'fallback', reason:'Missing or ambiguous semantic control'}
  console.log(JSON.stringify(result))
}`,
    { mode: 0o755 },
  )
  const plan = join(dir, 'plan.json')
  const example = JSON.parse(readFileSync(new URL('../evals/cu/plan.json', import.meta.url), 'utf8'))
  for (const [mode, expected, commands] of [
    ['takeover', 'ENV_BLOCKED', 'read\nfill\nclick\n'],
    ['unknown', 'NEEDS_REVIEW', 'read\nfill\n'],
    ['stale', 'PLAN_STALE', 'read\nfill\nclick\n'],
  ]) {
    // 终止事件也要禁止同会话的后续用例。若误入 heal，临时目录并非 Git 库，测试会失败。
    const cases = mode === 'stale' ? example.cases : [...example.cases, ...example.cases]
    writeFileSync(plan, JSON.stringify({ ...example, cases }))
    const out = join(dir, mode)
    const log = out + '.log'
    const run = spawnSync(
      process.execPath,
      [
        'src/cli.ts',
        'run',
        '--repo',
        dir,
        '--window',
        mode,
        '--platform',
        'macos',
        '--plan',
        plan,
        '--out',
        out,
        '--json',
        '--heal',
      ],
      {
        env: { ...process.env, PICIDAE_NATIVE_BIN: worker, LOG: log },
        encoding: 'utf8',
        timeout: 8000,
      },
    )
    assert.equal(run.status, 1, run.stderr)
    const summary = JSON.parse(run.stdout)
    assert.equal(summary.overall, expected)
    assert.equal(summary.healed, false)
    assert.equal(summary.triage.counts.total, 1)
    assert.equal(readFileSync(log, 'utf8'), commands)
    const report = JSON.parse(readFileSync(join(out, 'report.json'), 'utf8'))
    assert.equal(report.platform, 'macos')
    assert.equal(report.verified, false)
    assert.equal(report.results[0].status, mode === 'unknown' ? 'REVIEW' : 'BLOCKED')
  }
})

test('source repository grounds TodoMVC HTML controls directly without manual controls.json', () => {
  const dir = mkdtempSync(join(tmpdir(), 'picidae-todomvc-'))
  try {
    execFileSync('git', ['init', '-q'], { cwd: dir })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir })
    writeFileSync(
      join(dir, 'index.html'),
      `<!DOCTYPE html>
<html lang="en">
<body>
  <section class="todoapp">
    <input class="new-todo" placeholder="What needs to be done?" />
    <ul class="filters">
      <li><a href="#/" class="selected">All</a></li>
      <li><a href="#/active">Active</a></li>
      <li><a href="#/completed">Completed</a></li>
    </ul>
    <button class="clear-completed">Clear completed</button>
  </section>
</body>
</html>\n`,
    )
    execFileSync('git', ['add', '.'], { cwd: dir })
    execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: dir })

    const repo = repository(dir)
    const inv = repo.inventory()
    const targets = new Set(inv.controls.map(c => c.target))
    assert.ok(targets.has('All'))
    assert.ok(targets.has('Active'))
    assert.ok(targets.has('Completed'))
    assert.ok(targets.has('Clear completed'))
    assert.ok(targets.has('What needs to be done?'))

    const bindings = repo.bindings('index.html')
    const joined = bindings.map(b => b.text).join('\n')
    assert.match(joined, />Active<\/a>/)
    assert.match(joined, />Completed<\/a>/)
    assert.match(joined, />Clear completed<\/button>/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
