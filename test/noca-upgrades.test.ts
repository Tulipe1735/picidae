import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { generate } from '../src/agent.ts'
import { createAuditLog, redactText, redactValue } from '../src/audit.ts'
import { runCli } from '../src/cli.ts'
import { mapZoomPoint, visualLocator, zoomScreenshot } from '../src/grounding.ts'
import { modelClient, object, str } from '../src/model.ts'
import { readPlan, savePlan } from '../src/plans.ts'
import { decodePngRgba, encodePngRgba } from '../src/png.ts'
import { executionContextHash, normalizeExecutionContext } from '../src/schemas.ts'

async function withMockServer(
  handler: (
    body: any,
    headers: Record<string, string | string[] | undefined>,
    count: number,
  ) => {
    status?: number
    headers?: Record<string, string>
    body: unknown
  },
  work: (url: string) => Promise<void>,
) {
  let count = 0
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => {
      count++
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      const reply = handler(parsed, req.headers, count)
      res.writeHead(reply.status ?? 200, { 'Content-Type': 'application/json', ...reply.headers })
      res.end(JSON.stringify(reply.body))
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
  const port = (server.address() as AddressInfo).port
  try {
    await work(`http://127.0.0.1:${port}/v1`)
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
}

test('modelClient retries transient HTTP errors and content_filter with separate usage counters', async () => {
  const audits: Array<{ kind: string }> = []
  await withMockServer(
    (_body, _headers, count) => {
      if (count === 1) return { status: 429, headers: { 'retry-after': '0' }, body: { error: 'rate limited' } }
      if (count === 2) return { status: 503, body: { error: 'unavailable' } }
      if (count === 3) {
        return {
          status: 200,
          body: {
            choices: [{ finish_reason: 'content_filter', message: { content: '' } }],
            usage: { prompt_tokens: 10, completion_tokens: 2 },
          },
        }
      }
      return {
        status: 200,
        body: {
          choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ ok: 'yes' }) } }],
          usage: { prompt_tokens: 15, completion_tokens: 5 },
        },
      }
    },
    async endpoint => {
      const call = modelClient({
        model: 'test-model',
        provider: 'openai',
        endpoint,
        retries: 4,
        baseDelayMs: 1,
        onAudit: ev => audits.push({ kind: ev.kind }),
      })
      const raw = await call('sys', { q: 1 }, object({ ok: str }))
      assert.equal(raw, JSON.stringify({ ok: 'yes' }))
      assert.equal(call.usage?.calls, 1)
      assert.equal(call.usage?.requests, 4)
      assert.equal(call.usage?.retries, 3)
      assert.equal(call.usage?.inputTokens, 25)
      assert.equal(call.usage?.outputTokens, 7)
      assert.ok(audits.some(a => a.kind === 'model_retry'))
    },
  )
})

test('modelClient recovers from output length truncation and steps down reasoning effort', async () => {
  const seenEfforts: Array<string | undefined> = []
  const seenSystems: string[] = []
  await withMockServer(
    (body, _headers, count) => {
      seenEfforts.push(body.reasoning_effort)
      seenSystems.push(body.messages?.[0]?.content ?? '')
      if (count === 1) {
        return {
          status: 200,
          body: {
            choices: [{ finish_reason: 'length', message: { content: '{"ok":"cut' } }],
            usage: { prompt_tokens: 20, completion_tokens: 100 },
          },
        }
      }
      return {
        status: 200,
        body: {
          choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ ok: 'done' }) } }],
          usage: { prompt_tokens: 22, completion_tokens: 12 },
        },
      }
    },
    async endpoint => {
      const call = modelClient({
        model: 'test-model',
        provider: 'openai',
        endpoint,
        reasoning: 'xhigh',
        baseDelayMs: 1,
      })
      const raw = await call('sys', { q: 1 }, object({ ok: str }))
      assert.equal(raw, JSON.stringify({ ok: 'done' }))
      assert.deepEqual(seenEfforts, ['xhigh', 'high'])
      assert.match(seenSystems[1], /truncated by the output token limit/i)
      assert.equal(call.usage?.truncationRecoveries, 1)
      assert.equal(call.usage?.calls, 1)
      assert.equal(call.usage?.requests, 2)
    },
  )
})

test('zoomScreenshot crops and enlarges locally with accurate coordinate mapping', () => {
  const width = 400
  const height = 300
  const rgba = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4
      const inBox = x >= 250 && x < 270 && y >= 170 && y < 190
      rgba[i] = inBox ? 255 : 20
      rgba[i + 1] = inBox ? 40 : 30
      rgba[i + 2] = inBox ? 40 : 40
      rgba[i + 3] = 255
    }
  }
  const png = encodePngRgba(width, height, rgba)
  const zoomed = zoomScreenshot(png, { x: 200, y: 120, width: 120, height: 120, outputWidth: 600 })
  const decoded = decodePngRgba(zoomed.png)
  assert.equal(decoded.width, 600)
  assert.equal(decoded.height, 600)

  // Center of the red box (260, 180) is at offset (60, 60) inside the 120x120 crop => (300, 300) in 600x600 zoom.
  const centerIdx = (300 * 600 + 300) * 4
  assert.ok(decoded.data[centerIdx] > 200)
  const mapped = mapZoomPoint(300, 300, zoomed.mapping)
  assert.equal(mapped.x, 260)
  assert.equal(mapped.y, 180)

  assert.throws(() => zoomScreenshot(png, { x: 350, y: 0, width: 100, height: 50 }), /exceeds original/)
})

test('visualLocator performs two-stage zoom refinement and maps coordinates back to original frame', async () => {
  const width = 400
  const height = 300
  const rgba = new Uint8Array(width * height * 4).fill(128)
  const png = encodePngRgba(width, height, rgba)
  const stages: Array<{ stage: string; width: number; height: number }> = []

  await withMockServer(
    (body, _headers, count) => {
      const userParts = body.messages[1].content
      const meta = JSON.parse(userParts[0].text)
      stages.push({ stage: meta.stage, width: meta.width, height: meta.height })
      if (count === 1) {
        return {
          status: 200,
          body: {
            choices: [
              { finish_reason: 'stop', message: { content: JSON.stringify({ status: 'visible', x: 250, y: 170 }) } },
            ],
            usage: { prompt_tokens: 100, completion_tokens: 10 },
          },
        }
      }
      // Second stage returns slightly refined center in zoomed crop coordinates.
      return {
        status: 200,
        body: {
          choices: [
            {
              finish_reason: 'stop',
              message: {
                content: JSON.stringify({
                  status: 'visible',
                  x: Math.round(meta.width * 0.6),
                  y: Math.round(meta.height * 0.6),
                }),
              },
            },
          ],
          usage: { prompt_tokens: 80, completion_tokens: 8 },
        },
      }
    },
    async endpoint => {
      const locate = visualLocator({
        model: 'qwen3-vl:8b',
        endpoint,
        protocol: 'chat',
        zoom: true,
        zoomWindowRatio: 0.35,
        zoomOutputWidth: 700,
      })
      const result = await locate({ op: 'click', target: 'Submit', png, width, height })
      assert.equal(result.status, 'visible')
      assert.equal(stages.length, 2)
      assert.equal(stages[0].stage, 'coarse')
      assert.equal(stages[1].stage, 'zoom')
      assert.equal(stages[1].width, 700)
      assert.equal(result.input_tokens, 180)
      assert.equal(result.output_tokens, 18)
      assert.ok(result.zoom)
      assert.deepEqual(result.zoom.coarse, { status: 'visible', x: 250, y: 170 })
      // 0.6 of crop shifted +10% of cropW (140 -> +14) and cropH (105 -> +10.5) from coarse (250, 170)
      assert.ok(result.x > 250 && result.x <= 270)
      assert.ok(result.y > 170 && result.y <= 190)
    },
  )
})

test('audit redaction scrubs secrets and URLs, and executionContext stays separate from intent', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'picidae-audit-'))
  try {
    const scrubbed = redactText(
      'Authorization: Bearer secret_abc123456 https://u:p@example.com/a?token=xyz#frag sk-1234567890abcdef',
    )
    assert.ok(!scrubbed.includes('secret_abc123456'))
    assert.ok(!scrubbed.includes('token=xyz'))
    assert.ok(!scrubbed.includes('sk-1234567890abcdef'))
    assert.ok(scrubbed.includes('https://[REDACTED]@example.com/a?[REDACTED]#[REDACTED]'))

    const val = redactValue({
      apiKey: 'secret-value',
      nested: { authorization: 'Bearer abcdef123456', safe: 'ok' },
    }) as any
    assert.equal(val.apiKey, '[REDACTED]')
    assert.equal(val.nested.authorization, '[REDACTED]')
    assert.equal(val.nested.safe, 'ok')

    const audit = createAuditLog(join(dir, 'audit.jsonl'))
    audit.record({ phase: 'cli', kind: 'config', data: { token: 'top-secret', endpoint: 'https://a.test/v1?k=1' } })
    const logged = JSON.parse(readFileSync(join(dir, 'audit.jsonl'), 'utf8').trim())
    assert.equal(logged.seq, 1)
    assert.equal(logged.data.token, '[REDACTED]')
    assert.equal(logged.data.endpoint, 'https://a.test/v1?[REDACTED]')

    // ExecutionContext normalization and hashing are order-insensitive for constraints.
    const ctxA = normalizeExecutionContext({
      mode: 'dist',
      networkPolicy: 'isolated',
      constraints: ['no-external', 'read-only'],
    })
    const ctxB = normalizeExecutionContext({
      mode: 'dist',
      networkPolicy: 'isolated',
      constraints: ['read-only', 'no-external'],
    })
    assert.equal(executionContextHash(ctxA), executionContextHash(ctxB))
    assert.notEqual(
      executionContextHash(ctxA),
      executionContextHash({ mode: 'local', networkPolicy: 'local-only', constraints: ['read-only', 'no-external'] }),
    )

    // Verify generate() passes executionContext separately from user intent and round-trips through savePlan/readPlan.
    const seenPayloads: Array<Record<string, unknown>> = []
    let step = 0
    const mockCall = async (_sys: string, data: unknown) => {
      seenPayloads.push(data as Record<string, unknown>)
      step++
      if (step === 1) {
        return JSON.stringify({
          tasks: [{ trigger: '点击"提交"', outcome: '显示"成功"' }],
          keywords: ['submit'],
          blocked: '',
        })
      }
      if (step === 2) {
        return JSON.stringify({
          network: { policy: 'unspecified', quote: '' },
          checks: [{ kind: 'appears', target: '', expected: '成功' }],
          blocked: '',
        })
      }
      return JSON.stringify({
        path: '/form',
        steps: [{ op: 'click', target: '提交', value: '' }],
        blocked: '',
      })
    }
    const fakeRepo = {
      revision: 'abc123',
      snapshot: 'snap',
      count: 1,
      search: () => [{ file: 'src/Form.tsx', hits: ['1'] }],
      bindings: () => [
        { file: 'src/Form.tsx', line: 1, text: "path: '/form'" },
        { file: 'src/Form.tsx', line: 2, text: '<button>提交</button>' },
      ],
      read: () => ({ file: 'src/Form.tsx', hash: 'h', lines: [] }),
      inventory: () => ({ routes: new Map(), controls: [] }),
    }
    const plan = await generate({
      intent: '点击"提交"后显示"成功"',
      executionContext: ctxA,
      repo: fakeRepo as any,
      call: mockCall,
      record: () => {},
    })
    assert.equal(seenPayloads[0].intent, '点击"提交"后显示"成功"')
    assert.deepEqual(seenPayloads[0].executionContext, ctxA)
    assert.deepEqual(seenPayloads[1].executionContext, ctxA)
    assert.deepEqual(seenPayloads[2].executionContext, ctxA)

    const planDir = join(dir, 'plan')
    savePlan(planDir, plan)
    const reloaded = readPlan(planDir)
    assert.deepEqual(reloaded.executionContext, ctxA)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('packaged CLI bin/picidae.mjs supports --version, --help, and validate subcommand', async () => {
  const ver = spawnSync(process.execPath, ['bin/picidae.mjs', '--version'], { encoding: 'utf8' })
  assert.equal(ver.status, 0)
  assert.match(ver.stdout.trim(), /^\d+\.\d+\.\d+/)

  const help = spawnSync(process.execPath, ['bin/picidae.mjs', 'generate', '--help'], { encoding: 'utf8' })
  assert.equal(help.status, 0)
  assert.match(help.stdout, /picidae generate --repo DIR/)

  const dir = mkdtempSync(join(tmpdir(), 'picidae-cli-'))
  try {
    savePlan(dir, {
      version: 1,
      intent: 'Click submit and show OK',
      executionContext: { mode: 'dist', networkPolicy: 'isolated' },
      cases: [
        {
          scenario: 'Click submit',
          path: '/',
          steps: [{ op: 'click', target: 'Submit' }],
          checks: [
            { kind: 'appears', target: '', expected: 'OK' },
            { kind: 'meaning', target: '', expected: 'confirms submission' },
          ],
        },
      ],
    })
    const res = spawnSync(process.execPath, ['bin/picidae.mjs', 'validate', '--plan', dir, '--json'], {
      encoding: 'utf8',
    })
    assert.equal(res.status, 0, res.stderr)
    const summary = JSON.parse(res.stdout)
    assert.equal(summary.ok, true)
    assert.equal(summary.cases, 1)
    assert.equal(summary.steps, 1)
    assert.equal(summary.checks, 2)
    assert.equal(summary.semanticChecks, 1)
    assert.ok(typeof summary.executionContextHash === 'string' && summary.executionContextHash.length === 16)

    const code = await runCli(['validate', '--plan', dir, '--json'])
    assert.equal(code, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
