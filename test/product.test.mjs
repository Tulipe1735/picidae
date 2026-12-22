import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildGrillingBrief, intentHash, parseIntentCatalog, reconcileIntents, upsertIntentEntry } from '../src/intents.ts'
import { triageReport, triageRow } from '../src/triage.ts'
import { readPlan } from '../src/plans.ts'
import { healPlan } from '../src/repair.ts'
import { renderHtmlReport } from '../src/report_html.ts'
import { initProject, runCli } from '../src/cli.ts'

function makeTempGitRepo(files) {
  const dir = mkdtempSync(join(tmpdir(), 'av-prod-'))
  execFileSync('git', ['init', '-q'], { cwd: dir })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir })
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir })
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel)
    mkdirSync(join(full, '..'), { recursive: true })
    writeFileSync(full, content)
  }
  execFileSync('git', ['add', '.'], { cwd: dir })
  execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: dir })
  return dir
}

test('intent catalog parses i18n-style keys, normalizes hash, and supports upsert', () => {
  const md = `# Verification Intents

## [auth.login] User login
- target: web
- route: /login

Fill "Email" with "a@b.com" and click "Sign in".
Show "Welcome".

## [desktop.preview] Native preview
- target: desktop
- window: CU Target

Fill "Title" with "Sample" and click "Preview".
`
  const entries = parseIntentCatalog(md)
  assert.equal(entries.length, 2)
  assert.equal(entries[0].id, 'auth.login')
  assert.equal(entries[0].meta.route, '/login')
  assert.equal(entries[0].hash, intentHash('Fill "Email" with "a@b.com" and click "Sign in". Show "Welcome".'))
  assert.equal(entries[1].meta.target, 'desktop')

  assert.throws(() => parseIntentCatalog('## [dup] A\nfoo\n## [dup] B\nbar'), /Duplicate intent id/)

  const updated = upsertIntentEntry(md, {
    id: 'auth.login',
    title: 'User login v2',
    meta: { target: 'web', route: '/login' },
    intent: 'Fill "Email" and show "Dashboard".',
  })
  const reparsed = parseIntentCatalog(updated)
  assert.equal(reparsed.length, 2)
  assert.notEqual(reparsed[0].hash, entries[0].hash)
  assert.equal(reparsed[1].hash, entries[1].hash)
})

test('reconcileIntents classifies MISSING_PLAN, INTENT_EVOLVED, PLAN_STALE, ORPHAN_PLAN, and UNCOVERED_SURFACE', t => {
  const dir = makeTempGitRepo({
    'src/app/login/page.tsx': `export default function Login() {
  return <form><label>Email<input id="email" /></label><button>Sign in</button></form>
}\n`,
    'src/app/settings/page.tsx': `export default function Settings() {
  return <main><button>Save</button></main>
}\n`,
  })
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const intentFile = join(dir, 'verification', 'intent.md')
  const plansDir = join(dir, 'verification', 'plans')
  mkdirSync(plansDir, { recursive: true })

  const loginIntent = 'Fill "Email" and click "Sign in". Show "Welcome".'
  const evolvedIntent = 'After 5 wrong attempts lock for 5 minutes.'
  const staleIntent = 'Click "Save" on settings and show "Saved".'

  writeFileSync(intentFile, [
    '## [auth.login] Login',
    '- target: web',
    '- route: /login',
    '',
    loginIntent,
    '',
    '## [auth.lockout] Lockout',
    '- target: web',
    '',
    evolvedIntent,
    '',
    '## [settings.save] Save settings',
    '- target: web',
    '',
    staleIntent,
    '',
    '## [billing.new] New billing',
    '- target: web',
    '',
    'Open billing and show "Invoices".',
  ].join('\n'))

  writeFileSync(join(plansDir, 'auth.login.json'), JSON.stringify({
    version: 1,
    intentId: 'auth.login',
    intentHash: intentHash(loginIntent),
    intent: loginIntent,
    cases: [{
      scenario: 'Login',
      path: '/login',
      citations: ['src/app/login/page.tsx:2'],
      steps: [{ op: 'click', target: 'Sign in', value: '' }],
      checks: [{ kind: 'appears', target: '', expected: 'Welcome' }],
    }],
  }))

  writeFileSync(join(plansDir, 'auth.lockout.json'), JSON.stringify({
    version: 1,
    intentId: 'auth.lockout',
    intentHash: intentHash('After 3 wrong attempts lock for 10 minutes.'),
    intent: 'After 3 wrong attempts lock for 10 minutes.',
    cases: [{ scenario: 'Lockout', path: '/login', steps: [], checks: [] }],
  }))

  writeFileSync(join(plansDir, 'settings.save.json'), JSON.stringify({
    version: 1,
    intentId: 'settings.save',
    intentHash: intentHash(staleIntent),
    intent: staleIntent,
    cases: [{
      scenario: 'Save',
      path: '/settings',
      citations: ['src/app/deleted/page.tsx:10'],
      steps: [{ op: 'click', target: 'Old', value: '' }],
      checks: [{ kind: 'appears', target: '', expected: 'Saved' }],
    }],
  }))

  writeFileSync(join(plansDir, 'legacy.removed.json'), JSON.stringify({
    version: 1,
    intentId: 'legacy.removed',
    intentHash: 'deadbeef',
    intent: 'Removed feature',
    cases: [],
  }))

  const state = reconcileIntents({ repoDir: dir, intentFile, plansDir })
  const byId = new Map(state.items.map(i => [i.id, i.status]))
  assert.equal(byId.get('auth.login'), 'UP_TO_DATE')
  assert.equal(byId.get('auth.lockout'), 'INTENT_EVOLVED')
  assert.equal(byId.get('settings.save'), 'PLAN_STALE')
  assert.equal(byId.get('billing.new'), 'MISSING_PLAN')
  assert.equal(state.orphanPlans.length, 1)
  assert.equal(state.orphanPlans[0].id, 'legacy.removed')
  assert.equal(state.uncoveredSurfaces.some(u => u.route === '/settings'), true)

  // Anti-rubber-stamp grilling brief extracts surface controls without leaking logic
  const specFile = join(dir, 'spec.md')
  writeFileSync(specFile, '# Spec\n- User must receive error when email is empty\n')
  const brief = buildGrillingBrief({ repoDir: dir, specFile, intentFile, plansDir })
  assert.equal(brief.questions.some(q => q.source === 'spec'), true)
  assert.equal(brief.questions.some(q => q.source === 'interface_only' && q.route === '/settings'), true)
})

test('triageRow cleanly separates PASS, APP_BUG, PLAN_STALE, INTENT_EVOLVED, ENV_BLOCKED, and NEEDS_REVIEW', () => {
  const pass = triageRow({ id: '1', status: 'PASS', checks: [{ kind: 'appears', expected: 'OK', status: 'PASS' }], errors: [] })
  assert.equal(pass.category, 'PASS')

  const bug = triageRow({
    id: '2',
    status: 'FAIL',
    checks: [{ kind: 'noRequest', target: '', expected: '', status: 'FAIL', actual: ['POST /api/sms'] }],
    errors: [],
  })
  assert.equal(bug.category, 'APP_BUG')
  assert.equal(bug.healable, false)
  assert.equal(bug.agentHandoff.type, 'APP_BUG')

  const stale = triageRow({
    id: '3',
    status: 'BLOCKED',
    checks: [],
    errors: ['locator.click: Timeout waiting for locator("button:has-text(\'Preview\')")'],
  })
  assert.equal(stale.category, 'PLAN_STALE')
  assert.equal(stale.healable, true)

  const env = triageRow({ id: '4', status: 'BLOCKED', errors: ['User takeover'], checks: [] })
  assert.equal(env.category, 'ENV_BLOCKED')

  const uncertain = triageRow({
    id: '5',
    passed: false,
    trace: [{ op: 'click', target: 'Preview', delivery: 'uncertain' }],
    verdicts: [],
  })
  assert.equal(uncertain.category, 'NEEDS_REVIEW')

  const evolved = triageRow(
    { id: '6', status: 'FAIL', checks: [{ kind: 'appears', expected: 'Old', status: 'FAIL' }] },
    { plan: { intentHash: 'oldhash' }, intentEntry: { id: 'k', hash: 'newhash' } },
  )
  assert.equal(evolved.category, 'INTENT_EVOLVED')
})

test('healPlan deterministically re-binds renamed control & moved route while keeping the oracle separate', async t => {
  const dir = makeTempGitRepo({
    'src/app/drafts/page.tsx': `export default function Drafts() {
  return <main>
    <label>Draft Title<input id="draft-title" placeholder="Draft Title" /></label>
    <button>Show Preview</button>
    <button>Delete</button>
  </main>
}\n`,
  })
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const original = {
    version: 1,
    intentId: 'draft.preview',
    intentHash: intentHash('Fill title and preview.'),
    intent: 'Fill title and preview.',
    cases: [{
      scenario: 'Preview draft',
      path: '/draft',
      steps: [
        { op: 'fill', target: '#title', value: 'Sample' },
        { op: 'click', target: 'Preview', value: '' },
      ],
      checks: [
        { kind: 'appears', target: '', expected: 'Ready Sample' },
        { kind: 'noRequest', target: '', expected: '' },
      ],
    }],
  }

  // Refuses to heal when intent evolved
  await assert.rejects(
    healPlan({ plan: original, repoDir: dir, intentEntry: { id: 'draft.preview', hash: 'different-hash' } }),
    /Intent \[draft\.preview\] evolved/,
  )

  const res = await healPlan({ plan: original, repoDir: dir })
  assert.equal(res.healed, true)
  assert.ok(!JSON.stringify(res.bindings).includes('Ready Sample'))
  assert.equal(res.plan.cases[0].path, '/drafts')
  assert.equal(res.plan.cases[0].steps[0].target, '#draft-title')
  assert.equal(res.plan.cases[0].steps[1].target, 'Show Preview')
  assert.equal(res.plan.cases[0].steps[0].value, 'Sample')
  assert.deepEqual(res.plan.cases[0].checks, original.cases[0].checks)
})

test('model fallback receives only locators and cannot replace input values or oracle', async t => {
  const dir = makeTempGitRepo({ 'src/app/page.tsx': 'export default () => <input id="email" />' })
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const plan = { version: 1, intent: 'private intent', cases: [{
    scenario: 'Fill email', steps: [{ op: 'fill', target: '#xyz', value: 'private input' }],
    checks: [{ kind: 'appears', target: '', expected: 'private oracle' }],
  }] }
  const result = await healPlan({ plan, repoDir: dir, call: async (_, data, schema) => {
    assert.doesNotMatch(JSON.stringify(data), /private/)
    assert.deepEqual(Object.keys(schema.properties.steps.items.properties), ['target'])
    return JSON.stringify({ path: '', steps: [{ target: '#email' }], blocked: '' })
  } })
  assert.equal(result.changes[0].method, 'llm')
  assert.deepEqual(result.plan.cases[0].steps[0], { op: 'fill', target: '#email', value: 'private input' })
  assert.deepEqual(result.plan.cases[0].checks, plan.cases[0].checks)
})

test('split and heal replace only bindings, leaving the oracle file untouched', async t => {
  const dir = makeTempGitRepo({
    'src/app/drafts/page.tsx': 'export default () => <button>Show Preview</button>',
  })
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const legacy = join(dir, 'old.json')
  const bundle = join(dir, 'draft')
  const oracle = join(bundle, 'oracle.spec')
  const bindings = join(bundle, 'bindings.json')
  const plan = { version: 1, intent: 'Preview a draft', cases: [{
    scenario: 'Preview', path: '/draft', steps: [{ op: 'click', target: 'Preview' }],
    checks: [{ kind: 'appears', target: '', expected: 'Only in the oracle' }],
  }] }
  writeFileSync(legacy, JSON.stringify(plan))
  assert.equal(await runCli(['split', '--plan', legacy, '--out', bundle]), 0)
  const before = readFileSync(oracle)
  const inode = statSync(oracle).ino
  assert.deepEqual(JSON.parse(before).cases[0], { oracle: plan.cases[0].checks })
  assert.equal(await runCli(['heal', '--repo', dir, '--plan', bundle, '--write']), 0)
  assert.deepEqual(readFileSync(oracle), before)
  assert.equal(statSync(oracle).ino, inode)
  assert.doesNotMatch(readFileSync(bindings, 'utf8'), /Only in the oracle|checksHash|"checks"/)
  const repaired = readPlan(bindings)
  assert.equal(repaired.cases[0].steps[0].target, 'Show Preview')
  assert.deepEqual(repaired.cases[0].checks, plan.cases[0].checks)
  assert.deepEqual(readPlan(legacy), plan)
  writeFileSync(bindings, '{"cases":[]}')
  assert.throws(() => readPlan(bundle), /case counts differ/)
})

test('renderHtmlReport and CLI init/report work end-to-end on real desktop & web reports', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'av-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const init = initProject(dir)
  assert.equal(existsSync(init.configPath), true)
  assert.equal(existsSync(init.intentPath), true)

  const desktopReport = JSON.parse(readFileSync(new URL('../results/cu/win32-canvas-tiered-overlay.json', import.meta.url), 'utf8'))
  const html = renderHtmlReport({ report: desktopReport })
  assert.match(html, /Picidae Troubleshooting Report/)
  assert.match(html, /win32_pixel/)
  assert.match(html, /confirmed_visual/)
  assert.match(html, /Desktop Non-Interference Monitor/)

  const outHtml = join(dir, 'out', 'report.html')
  mkdirSync(join(dir, 'out'), { recursive: true })
  const code = await runCli(['report', '--in', 'results/cu/win32-canvas-tiered-overlay.json', '--out', outHtml, '--json'])
  assert.equal(code, 0)
  assert.equal(existsSync(outHtml), true)
  assert.equal(existsSync(join(dir, 'out', 'triage.json')), true)
  const triage = JSON.parse(readFileSync(join(dir, 'out', 'triage.json'), 'utf8'))
  assert.equal(triage.overall, 'PASS')

  // Web APP_BUG report includes copyable agent handoff
  const bugReport = {
    intent: 'No sms leak',
    results: [{
      id: '1-1440',
      scenario: 'Short code',
      status: 'FAIL',
      checks: [{ kind: 'noRequest', target: '', expected: '', status: 'FAIL', actual: ['POST /api/sms'] }],
      requests: [{ method: 'POST', path: '/api/sms', status: 200 }],
      consoleErrors: ['TypeError: x is undefined'],
      errors: [],
    }],
  }
  const bugTriage = triageReport(bugReport)
  assert.equal(bugTriage.overall, 'APP_BUG')
  const bugHtml = renderHtmlReport({ report: bugReport, triage: bugTriage })
  assert.match(bugHtml, /Coding Agent Repair Handoff/)
  assert.match(bugHtml, /POST \/api\/sms/)
})

test('headed replay rejects non-Playwright backends before opening a session', async () => {
  const plan = join(import.meta.dirname, '../demos/online-mall/terra-plan.json')
  const args = ['run', '--headed', '--plan', plan, '--out', join(tmpdir(), 'picidae-unused')]
  await assert.rejects(runCli([...args, '--web-backend', 'ego']), /requires the Playwright Web backend/)
  await assert.rejects(runCli([...args, '--target', 'desktop']), /Web replay only/)
})
