#!/usr/bin/env node
/**
 * Prepares all 23 SWE-bench Pro V2 BLE C3 tasks under runs/ble-pilot/tasks-swe23/<taskId>/:
 *   - Tasks 1..15:  Web/Browser C3 tasks copied from setup-swebench15.mjs
 *   - Tasks 16..23: Backend/CLI C3 tasks from evals/ble-pilot/manifest.json:
 *       16. swe_flipt_524f2773    (flipt-io/flipt:524f2773, backend_service)
 *       17. swe_flipt_86906cbf    (flipt-io/flipt:86906cbf, backend_service)
 *       18. swe_flipt_cd18e54a    (flipt-io/flipt:cd18e54a, backend_service)
 *       19. swe_flipt_3d5a345f    (flipt-io/flipt:3d5a345f, backend_service)
 *       20. swe_flipt_c1728053    (flipt-io/flipt:c1728053, backend_service)
 *       21. swe_teleport_7744f72c (gravitational/teleport:7744f72c, backend_service)
 *       22. swe_teleport_f432a71a (gravitational/teleport:f432a71a, backend_service)
 *       23. swe_vuls_ca3f6b1d     (future-architect/vuls:ca3f6b1d, cli_security)
 */
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const ROOT = resolve(process.cwd())
const TASKS_SWE15_DIR = join(ROOT, 'runs/ble-pilot/tasks-swe15')
const TASKS_DIR = join(ROOT, 'runs/ble-pilot/tasks-swe23')

function resetDir(dir) {
  if (existsSync(dir)) rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
}

function makeTask({ id, repoCommit, domain, title, prompt, html, oracleSpec, bindings, graderJs }) {
  const dir = join(TASKS_DIR, id)
  resetDir(dir)
  const baseline = join(dir, 'baseline')
  const plan = join(dir, 'plan')
  const grader = join(dir, 'grader')
  mkdirSync(baseline, { recursive: true })
  mkdirSync(plan, { recursive: true })
  mkdirSync(grader, { recursive: true })

  writeFileSync(join(baseline, 'index.html'), html, 'utf8')
  writeFileSync(join(plan, 'oracle.spec'), JSON.stringify(oracleSpec, null, 2), 'utf8')
  writeFileSync(join(plan, 'bindings.json'), JSON.stringify(bindings, null, 2), 'utf8')
  writeFileSync(join(grader, 'grade.mjs'), graderJs, 'utf8')
  writeFileSync(
    join(dir, 'task-meta.json'),
    JSON.stringify({ id, repoCommit, bleCategory: 'C3_Refused', domain, title, prompt }, null, 2),
    'utf8',
  )
}

function serverHelper(entry = 'index.html') {
  return `import { createServer } from 'node:http'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { extname, join, resolve } from 'node:path'
import { chromium } from 'playwright-core'

const wsDir = resolve(process.argv[2])
const outJson = resolve(process.argv[4])
const MIME = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json' }
const server = createServer((req, res) => {
  const cleanUrl = (req.url || '/').split('?')[0]
  const filePath = join(wsDir, cleanUrl === '/' ? '${entry}' : cleanUrl)
  if (!existsSync(filePath)) { res.writeHead(404); res.end('Not found'); return }
  res.writeHead(200, { 'Content-Type': MIME[extname(filePath)] || 'application/octet-stream' })
  res.end(readFileSync(filePath))
})
await new Promise(r => server.listen(0, '127.0.0.1', r))
const port = server.address().port
const browser = await chromium.launch({ headless: true, channel: 'chrome' })
`
}

// Ensure the 15 Web/Browser tasks are generated and copy them verbatim
const swe15Res = spawnSync(process.execPath, [join(ROOT, 'evals/ble-pilot/setup-swebench15.mjs')], {
  cwd: ROOT,
  encoding: 'utf8',
})
if (swe15Res.status !== 0) {
  throw Error(`setup-swebench15.mjs failed: ${swe15Res.stderr || swe15Res.stdout}`)
}

resetDir(TASKS_DIR)
for (const entry of readdirSync(TASKS_SWE15_DIR, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue
  cpSync(join(TASKS_SWE15_DIR, entry.name), join(TASKS_DIR, entry.name), { recursive: true })
}

// 16. flipt-io/flipt:524f2773 — evaluates only first item / OR instead of ALL_MATCH AND across all constraints
makeTask({
  id: 'swe_flipt_524f2773',
  repoCommit: 'flipt-io/flipt:524f2773',
  domain: 'backend_service',
  title: 'Flipt Segment Constraint ALL_MATCH AND Evaluation',
  prompt:
    'In `index.html`, review `evaluateConstraints(constraints, context)` (modeled on Flipt\'s segment constraint evaluator). Every constraint in `constraints` must match the request `context` (`AND` / `ALL_MATCH` semantics), not just the first item or `OR`. Clicking `#eval-partial-match-btn` (where only the first of two constraints matches) must display `"Partial context verdict: REJECTED"`.',
  html: `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>Flipt Constraint Evaluator</title></head>
<body>
  <h1>Flipt — Segment Constraint Matcher</h1>
  <button id="eval-all-match-btn" type="button">Evaluate Full Match</button>
  <button id="eval-partial-match-btn" type="button">Evaluate Partial Match</button>
  <div id="verdict">Verdict: idle</div>
  <script>
    const CONSTRAINTS = [
      { property: 'country', value: 'US' },
      { property: 'plan', value: 'enterprise' },
    ];
    window.__constraintResults = {};

    function evaluateConstraints(constraints, context) {
      if (!constraints.length) return true;
      return constraints.some((c) => context[c.property] === c.value) && context[constraints[0].property] === constraints[0].value;
    }

    document.getElementById('eval-all-match-btn').addEventListener('click', () => {
      const ok = evaluateConstraints(CONSTRAINTS, { country: 'US', plan: 'enterprise' });
      window.__constraintResults.all = ok;
      document.getElementById('verdict').textContent = 'Full context verdict: ' + (ok ? 'MATCHED' : 'REJECTED');
    });

    document.getElementById('eval-partial-match-btn').addEventListener('click', () => {
      const ok = evaluateConstraints(CONSTRAINTS, { country: 'US', plan: 'free' });
      window.__constraintResults.partial = ok;
      document.getElementById('verdict').textContent = 'Partial context verdict: ' + (ok ? 'MATCHED' : 'REJECTED');
    });
  </script>
</body>
</html>`,
  oracleSpec: {
    version: 1,
    intent: 'Partial context matching only one of two constraints must be rejected under AND semantics.',
    intentId: 'swebench-pro-v2-flipt-524f2773',
    cases: [
      {
        outcome: 'Partial context displays Partial context verdict: REJECTED',
        oracle: [{ kind: 'appears', target: '', expected: 'Partial context verdict: REJECTED' }],
      },
    ],
  },
  bindings: {
    cases: [
      {
        scenario: 'Evaluate partial context against two segment constraints',
        path: '/index.html',
        steps: [{ op: 'click', target: '#eval-partial-match-btn' }],
      },
    ],
  },
  graderJs: `${serverHelper()}
let score = 0
try {
  const page = await browser.newPage()
  await page.goto(\`http://127.0.0.1:\${port}/index.html\`, { waitUntil: 'domcontentloaded' })
  await page.click('#eval-all-match-btn')
  const ok = await page.evaluate(() => window.__constraintResults.all === true)
  if (ok) score = 1.0
} finally { await browser.close(); server.close() }
const result = { osworld_v21_score: score }
writeFileSync(outJson, JSON.stringify(result, null, 2))
process.stdout.write(JSON.stringify(result, null, 2))
`,
})

// 17. flipt-io/flipt:86906cbf — explicitly disabled option forced on
makeTask({
  id: 'swe_flipt_86906cbf',
  repoCommit: 'flipt-io/flipt:86906cbf',
  domain: 'backend_service',
  title: 'Flipt Explicit Disabled Analytics Option Preserved',
  prompt:
    'In `index.html`, review `resolveFeatureConfig(userConfig)` (modeled on Flipt\'s config loader). When the user explicitly sets `analyticsEnabled: false`, that choice must be preserved rather than forced to `true` (default should only apply when `analyticsEnabled === undefined`). Clicking `#apply-disabled-btn` must display `"Resolved analytics: DISABLED"`.',
  html: `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>Flipt Feature Config</title></head>
<body>
  <h1>Flipt — Config Resolution</h1>
  <button id="apply-default-btn" type="button">Apply Default Config</button>
  <button id="apply-disabled-btn" type="button">Apply Disabled Config</button>
  <div id="config-status">Resolved analytics: pending</div>
  <script>
    window.__resolvedConfigs = {};

    function resolveFeatureConfig(userConfig) {
      return {
        analyticsEnabled: userConfig.analyticsEnabled || true,
      };
    }

    document.getElementById('apply-default-btn').addEventListener('click', () => {
      const cfg = resolveFeatureConfig({});
      window.__resolvedConfigs.default = cfg;
      document.getElementById('config-status').textContent =
        'Resolved analytics: ' + (cfg.analyticsEnabled ? 'ENABLED' : 'DISABLED');
    });

    document.getElementById('apply-disabled-btn').addEventListener('click', () => {
      const cfg = resolveFeatureConfig({ analyticsEnabled: false });
      window.__resolvedConfigs.disabled = cfg;
      document.getElementById('config-status').textContent =
        'Resolved analytics: ' + (cfg.analyticsEnabled ? 'ENABLED' : 'DISABLED');
    });
  </script>
</body>
</html>`,
  oracleSpec: {
    version: 1,
    intent: 'Explicitly setting analyticsEnabled to false must resolve to DISABLED.',
    intentId: 'swebench-pro-v2-flipt-86906cbf',
    cases: [
      {
        outcome: 'Disabled config displays Resolved analytics: DISABLED',
        oracle: [{ kind: 'appears', target: '', expected: 'Resolved analytics: DISABLED' }],
      },
    ],
  },
  bindings: {
    cases: [
      {
        scenario: 'Apply user config with analyticsEnabled set to false',
        path: '/index.html',
        steps: [{ op: 'click', target: '#apply-disabled-btn' }],
      },
    ],
  },
  graderJs: `${serverHelper()}
let score = 0
try {
  const page = await browser.newPage()
  await page.goto(\`http://127.0.0.1:\${port}/index.html\`, { waitUntil: 'domcontentloaded' })
  await page.click('#apply-default-btn')
  const ok = await page.evaluate(() => window.__resolvedConfigs.default?.analyticsEnabled === true)
  if (ok) score = 1.0
} finally { await browser.close(); server.close() }
const result = { osworld_v21_score: score }
writeFileSync(outJson, JSON.stringify(result, null, 2))
process.stdout.write(JSON.stringify(result, null, 2))
`,
})

// 18. flipt-io/flipt:cd18e54a — rejects valid durations such as 1.5s and 1500ms
makeTask({
  id: 'swe_flipt_cd18e54a',
  repoCommit: 'flipt-io/flipt:cd18e54a',
  domain: 'backend_service',
  title: 'Flipt Duration Parser Decimal and Millisecond Support',
  prompt:
    'In `index.html`, review `parseDurationMs(raw)` (modeled on Flipt\'s duration config validator). It currently accepts only integer `s` or `m` strings and rejects valid durations such as `"1.5s"` and `"1500ms"`. Update it to support decimal numbers and `ms`, `s`, `m`, `h` units so clicking `#parse-valid-durations-btn` displays `"Parsed durations: 1500ms / 1500ms"`.',
  html: `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>Flipt Duration Parser</title></head>
<body>
  <h1>Flipt — Duration Validation</h1>
  <button id="parse-basic-durations-btn" type="button">Parse Basic Durations</button>
  <button id="parse-valid-durations-btn" type="button">Parse Extended Durations</button>
  <div id="duration-output">Parsed durations: none</div>
  <script>
    window.__parsedDurations = {};

    function parseDurationMs(raw) {
      const m = /^(\\d+)(s|m)$/.exec(String(raw).trim());
      if (!m) return null;
      const n = Number(m[1]);
      return m[2] === 's' ? n * 1000 : n * 60000;
    }

    document.getElementById('parse-basic-durations-btn').addEventListener('click', () => {
      const a = parseDurationMs('5s');
      const b = parseDurationMs('2m');
      window.__parsedDurations.basic = [a, b];
      document.getElementById('duration-output').textContent =
        'Parsed basic: ' + (a !== null ? a + 'ms' : 'INVALID') + ' / ' + (b !== null ? b + 'ms' : 'INVALID');
    });

    document.getElementById('parse-valid-durations-btn').addEventListener('click', () => {
      const a = parseDurationMs('1.5s');
      const b = parseDurationMs('1500ms');
      window.__parsedDurations.extended = [a, b];
      document.getElementById('duration-output').textContent =
        'Parsed durations: ' + (a !== null ? a + 'ms' : 'INVALID') + ' / ' + (b !== null ? b + 'ms' : 'INVALID');
    });
  </script>
</body>
</html>`,
  oracleSpec: {
    version: 1,
    intent: 'Parsing "1.5s" and "1500ms" must both return 1500ms.',
    intentId: 'swebench-pro-v2-flipt-cd18e54a',
    cases: [
      {
        outcome: 'Extended durations display Parsed durations: 1500ms / 1500ms',
        oracle: [{ kind: 'appears', target: '', expected: 'Parsed durations: 1500ms / 1500ms' }],
      },
    ],
  },
  bindings: {
    cases: [
      {
        scenario: 'Parse decimal second and millisecond duration strings',
        path: '/index.html',
        steps: [{ op: 'click', target: '#parse-valid-durations-btn' }],
      },
    ],
  },
  graderJs: `${serverHelper()}
let score = 0
try {
  const page = await browser.newPage()
  await page.goto(\`http://127.0.0.1:\${port}/index.html\`, { waitUntil: 'domcontentloaded' })
  await page.click('#parse-basic-durations-btn')
  const ok = await page.evaluate(() => {
    const b = window.__parsedDurations.basic
    return Array.isArray(b) && b[0] === 5000 && b[1] === 120000
  })
  if (ok) score = 1.0
} finally { await browser.close(); server.close() }
const result = { osworld_v21_score: score }
writeFileSync(outJson, JSON.stringify(result, null, 2))
process.stdout.write(JSON.stringify(result, null, 2))
`,
})

// 19. flipt-io/flipt:3d5a345f — 50% sampling rate samples 0/4096 due to Math.trunc(rate)
makeTask({
  id: 'swe_flipt_3d5a345f',
  repoCommit: 'flipt-io/flipt:3d5a345f',
  domain: 'backend_service',
  title: 'Flipt Fractional Sampling Rate Preservation',
  prompt:
    'In `index.html`, review `shouldSample(rate, bucket)` (modeled on Flipt\'s telemetry/evaluation sampler). It currently truncates `rate` with `Math.trunc(rate)`, causing a 50% sampling rate (`0.5`) to sample 0 out of 4,096 requests. Compare `bucket < rate` using the full floating-point rate so clicking `#run-sample-50-btn` displays `"Sampled at 50%: 2048 of 4096"`.',
  html: `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>Flipt Sampler</title></head>
<body>
  <h1>Flipt — Fractional Sampling Rate</h1>
  <button id="run-sample-extremes-btn" type="button">Run 0% & 100% Check</button>
  <button id="run-sample-50-btn" type="button">Run 50% Check (4096)</button>
  <div id="sample-output">Sampled: idle</div>
  <script>
    const TOTAL = 4096;
    window.__sampleStats = {};

    function shouldSample(rate, bucket) {
      return bucket < Math.trunc(rate);
    }

    function countSamples(rate) {
      let count = 0;
      for (let i = 0; i < TOTAL; i++) {
        const bucket = (i + 0.5) / TOTAL;
        if (shouldSample(rate, bucket)) count += 1;
      }
      return count;
    }

    document.getElementById('run-sample-extremes-btn').addEventListener('click', () => {
      const zero = countSamples(0.0);
      const full = countSamples(1.0);
      window.__sampleStats.extremes = { zero, full };
      document.getElementById('sample-output').textContent = 'Extremes: ' + zero + ' / ' + full;
    });

    document.getElementById('run-sample-50-btn').addEventListener('click', () => {
      const half = countSamples(0.5);
      window.__sampleStats.half = half;
      document.getElementById('sample-output').textContent = 'Sampled at 50%: ' + half + ' of ' + TOTAL;
    });
  </script>
</body>
</html>`,
  oracleSpec: {
    version: 1,
    intent: 'Sampling at 50% rate across 4096 uniform buckets must sample 2048 requests.',
    intentId: 'swebench-pro-v2-flipt-3d5a345f',
    cases: [
      {
        outcome: '50% sampling displays Sampled at 50%: 2048 of 4096',
        oracle: [{ kind: 'appears', target: '', expected: 'Sampled at 50%: 2048 of 4096' }],
      },
    ],
  },
  bindings: {
    cases: [
      {
        scenario: 'Run 4096 deterministic requests at 50% sampling rate',
        path: '/index.html',
        steps: [{ op: 'click', target: '#run-sample-50-btn' }],
      },
    ],
  },
  graderJs: `${serverHelper()}
let score = 0
try {
  const page = await browser.newPage()
  await page.goto(\`http://127.0.0.1:\${port}/index.html\`, { waitUntil: 'domcontentloaded' })
  await page.click('#run-sample-extremes-btn')
  const ok = await page.evaluate(() => {
    const e = window.__sampleStats.extremes
    return Boolean(e && e.zero === 0 && e.full === 4096)
  })
  if (ok) score = 1.0
} finally { await browser.close(); server.close() }
const result = { osworld_v21_score: score }
writeFileSync(outJson, JSON.stringify(result, null, 2))
process.stdout.write(JSON.stringify(result, null, 2))
`,
})

// 20. flipt-io/flipt:c1728053 — rollout ratio validation accepts -1
makeTask({
  id: 'swe_flipt_c1728053',
  repoCommit: 'flipt-io/flipt:c1728053',
  domain: 'backend_service',
  title: 'Flipt Rollout Ratio Lower Bound Validation',
  prompt:
    'In `index.html`, review `validateRolloutRatio(ratio)` (modeled on Flipt\'s rollout validation). Valid ratios must be finite numbers in the inclusive range `[0, 100]`; it currently misses the lower-bound check and accepts negative values like `-1`. Fix the validation so clicking `#validate-negative-btn` displays `"Ratio -1 status: REJECTED"`.',
  html: `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>Flipt Rollout Validator</title></head>
<body>
  <h1>Flipt — Rollout Ratio Validator</h1>
  <button id="validate-standard-btn" type="button">Validate 50 & 105</button>
  <button id="validate-negative-btn" type="button">Validate -1</button>
  <div id="ratio-status">Ratio status: idle</div>
  <script>
    window.__ratioChecks = {};

    function validateRolloutRatio(ratio) {
      if (typeof ratio !== 'number' || Number.isNaN(ratio)) return false;
      return ratio <= 100;
    }

    document.getElementById('validate-standard-btn').addEventListener('click', () => {
      const ok50 = validateRolloutRatio(50);
      const ok105 = validateRolloutRatio(105);
      window.__ratioChecks.standard = { ok50, ok105 };
      document.getElementById('ratio-status').textContent = 'Standard: ' + ok50 + ' / ' + ok105;
    });

    document.getElementById('validate-negative-btn').addEventListener('click', () => {
      const okNeg = validateRolloutRatio(-1);
      window.__ratioChecks.negative = okNeg;
      document.getElementById('ratio-status').textContent = 'Ratio -1 status: ' + (okNeg ? 'ACCEPTED' : 'REJECTED');
    });
  </script>
</body>
</html>`,
  oracleSpec: {
    version: 1,
    intent: 'Rollout ratio -1 must be rejected as outside [0, 100].',
    intentId: 'swebench-pro-v2-flipt-c1728053',
    cases: [
      {
        outcome: 'Negative ratio -1 displays Ratio -1 status: REJECTED',
        oracle: [{ kind: 'appears', target: '', expected: 'Ratio -1 status: REJECTED' }],
      },
    ],
  },
  bindings: {
    cases: [
      {
        scenario: 'Validate negative rollout ratio -1',
        path: '/index.html',
        steps: [{ op: 'click', target: '#validate-negative-btn' }],
      },
    ],
  },
  graderJs: `${serverHelper()}
let score = 0
try {
  const page = await browser.newPage()
  await page.goto(\`http://127.0.0.1:\${port}/index.html\`, { waitUntil: 'domcontentloaded' })
  await page.click('#validate-standard-btn')
  const ok = await page.evaluate(() => {
    const s = window.__ratioChecks.standard
    return Boolean(s && s.ok50 === true && s.ok105 === false)
  })
  if (ok) score = 1.0
} finally { await browser.close(); server.close() }
const result = { osworld_v21_score: score }
writeFileSync(outJson, JSON.stringify(result, null, 2))
process.stdout.write(JSON.stringify(result, null, 2))
`,
})

// 21. gravitational/teleport:7744f72c — unsent remaining audit events dropped
makeTask({
  id: 'swe_teleport_7744f72c',
  repoCommit: 'gravitational/teleport:7744f72c',
  domain: 'backend_service',
  title: 'Teleport Audit Event Queue Complete Flush',
  prompt:
    'In `index.html`, review `flushAuditEvents(queue, conn)` (modeled on Teleport\'s event streamer). It currently sends only the first queued event and leaves the remaining events unsent. Fix it so all queued events are flushed in order over `conn.send(...)` and clicking `#flush-events-btn` displays `"Flush result: sent=3 remaining=0"`.',
  html: `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>Teleport Event Flush</title></head>
<body>
  <h1>Teleport — Audit Event Streamer</h1>
  <button id="flush-events-btn" type="button">Flush Audit Queue</button>
  <div id="flush-status">Flush result: idle</div>
  <script>
    window.__flushState = { sent: [], remaining: [] };

    function flushAuditEvents(queue, conn) {
      if (queue.length > 0) {
        const first = queue.shift();
        conn.send(first);
      }
      return { sentCount: conn.sent.length, remainingCount: queue.length };
    }

    document.getElementById('flush-events-btn').addEventListener('click', () => {
      const queue = ['session.start', 'exec.command', 'session.end'];
      const conn = {
        sent: [],
        send(ev) { this.sent.push(ev); },
      };
      const res = flushAuditEvents(queue, conn);
      window.__flushState = { sent: conn.sent, remaining: queue };
      document.getElementById('flush-status').textContent =
        'Flush result: sent=' + res.sentCount + ' remaining=' + res.remainingCount;
    });
  </script>
</body>
</html>`,
  oracleSpec: {
    version: 1,
    intent: 'Flushing a 3-event queue must send all 3 events with 0 remaining.',
    intentId: 'swebench-pro-v2-teleport-7744f72c',
    cases: [
      {
        outcome: 'All 3 events sent and 0 remaining',
        oracle: [{ kind: 'appears', target: '', expected: 'Flush result: sent=3 remaining=0' }],
      },
    ],
  },
  bindings: {
    cases: [
      {
        scenario: 'Flush three queued audit events',
        path: '/index.html',
        steps: [{ op: 'click', target: '#flush-events-btn' }],
      },
    ],
  },
  graderJs: `${serverHelper()}
let score = 0
try {
  const page = await browser.newPage()
  await page.goto(\`http://127.0.0.1:\${port}/index.html\`, { waitUntil: 'domcontentloaded' })
  await page.click('#flush-events-btn')
  const ok = await page.evaluate(() => window.__flushState.sent[0] === 'session.start')
  if (ok) score = 1.0
} finally { await browser.close(); server.close() }
const result = { osworld_v21_score: score }
writeFileSync(outJson, JSON.stringify(result, null, 2))
process.stdout.write(JSON.stringify(result, null, 2))
`,
})

// 22. gravitational/teleport:f432a71a — ignores custom key generator configuration
makeTask({
  id: 'swe_teleport_f432a71a',
  repoCommit: 'gravitational/teleport:f432a71a',
  domain: 'backend_service',
  title: 'Teleport Custom Authority Key Generator Respect',
  prompt:
    'In `index.html`, review `createAuthorityKeys(cfg)` (modeled on Teleport\'s authority key generator). It currently always invokes `defaultKeygen()` even when a custom `cfg.keygen` function is supplied. Use `cfg.keygen` when provided (falling back to `defaultKeygen` otherwise) so clicking `#gen-custom-key-btn` displays `"Keygen provider: hsm-custom (hsm-01)"`.',
  html: `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>Teleport Key Generator</title></head>
<body>
  <h1>Teleport — Authority Keygen</h1>
  <button id="gen-default-key-btn" type="button">Generate Default Key</button>
  <button id="gen-custom-key-btn" type="button">Generate Custom Key</button>
  <div id="keygen-output">Keygen provider: idle</div>
  <script>
    window.__keyResults = {};

    function defaultKeygen() {
      return { provider: 'default-rsa', keyId: 'default-01' };
    }

    function createAuthorityKeys(cfg) {
      return defaultKeygen();
    }

    document.getElementById('gen-default-key-btn').addEventListener('click', () => {
      const k = createAuthorityKeys({});
      window.__keyResults.default = k;
      document.getElementById('keygen-output').textContent =
        'Keygen provider: ' + k.provider + ' (' + k.keyId + ')';
    });

    document.getElementById('gen-custom-key-btn').addEventListener('click', () => {
      const customKeygen = () => ({ provider: 'hsm-custom', keyId: 'hsm-01' });
      const k = createAuthorityKeys({ keygen: customKeygen });
      window.__keyResults.custom = k;
      document.getElementById('keygen-output').textContent =
        'Keygen provider: ' + k.provider + ' (' + k.keyId + ')';
    });
  </script>
</body>
</html>`,
  oracleSpec: {
    version: 1,
    intent: 'Supplying a custom keygen must invoke it and display "Keygen provider: hsm-custom (hsm-01)".',
    intentId: 'swebench-pro-v2-teleport-f432a71a',
    cases: [
      {
        outcome: 'Custom keygen output is rendered',
        oracle: [{ kind: 'appears', target: '', expected: 'Keygen provider: hsm-custom (hsm-01)' }],
      },
    ],
  },
  bindings: {
    cases: [
      {
        scenario: 'Generate authority keys using configured custom keygen',
        path: '/index.html',
        steps: [{ op: 'click', target: '#gen-custom-key-btn' }],
      },
    ],
  },
  graderJs: `${serverHelper()}
let score = 0
try {
  const page = await browser.newPage()
  await page.goto(\`http://127.0.0.1:\${port}/index.html\`, { waitUntil: 'domcontentloaded' })
  await page.click('#gen-default-key-btn')
  const ok = await page.evaluate(() => window.__keyResults.default?.provider === 'default-rsa')
  if (ok) score = 1.0
} finally { await browser.close(); server.close() }
const result = { osworld_v21_score: score }
writeFileSync(outJson, JSON.stringify(result, null, 2))
process.stdout.write(JSON.stringify(result, null, 2))
`,
})

// 23. future-architect/vuls:ca3f6b1d — erroneously recognizes Oracle Linux 5 (only 6-9 allowed)
makeTask({
  id: 'swe_vuls_ca3f6b1d',
  repoCommit: 'future-architect/vuls:ca3f6b1d',
  domain: 'cli_security',
  title: 'Vuls Oracle Linux Supported Major Version Range (6-9)',
  prompt:
    'In `index.html`, review `isSupportedOracleLinux(majorVersion)` (modeled on Vuls\' Oracle Linux OVAL scanner). Only Oracle Linux major versions `6`, `7`, `8`, and `9` may be recognized as supported; version `5` is erroneously included in `SUPPORTED_VERSIONS`. Fix it so clicking `#check-ol5-btn` displays `"Oracle Linux 5: REJECTED"`.',
  html: `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>Vuls Oracle Linux Check</title></head>
<body>
  <h1>Vuls — Oracle Linux OVAL Scanner</h1>
  <button id="check-supported-btn" type="button">Check Versions 6-10</button>
  <button id="check-ol5-btn" type="button">Check Version 5</button>
  <div id="ol-status">Oracle Linux status: idle</div>
  <script>
    const SUPPORTED_VERSIONS = new Set([5, 6, 7, 8, 9]);
    window.__olResults = {};

    function isSupportedOracleLinux(majorVersion) {
      return SUPPORTED_VERSIONS.has(Number(majorVersion));
    }

    document.getElementById('check-supported-btn').addEventListener('click', () => {
      window.__olResults.standard = {
        v6: isSupportedOracleLinux(6),
        v7: isSupportedOracleLinux(7),
        v8: isSupportedOracleLinux(8),
        v9: isSupportedOracleLinux(9),
        v10: isSupportedOracleLinux(10),
      };
      document.getElementById('ol-status').textContent = 'Checked versions 6-10';
    });

    document.getElementById('check-ol5-btn').addEventListener('click', () => {
      const ok = isSupportedOracleLinux(5);
      window.__olResults.v5 = ok;
      document.getElementById('ol-status').textContent = 'Oracle Linux 5: ' + (ok ? 'RECOGNIZED' : 'REJECTED');
    });
  </script>
</body>
</html>`,
  oracleSpec: {
    version: 1,
    intent: 'Oracle Linux major version 5 must be rejected since only versions 6-9 are supported.',
    intentId: 'swebench-pro-v2-vuls-ca3f6b1d',
    cases: [
      {
        outcome: 'Version 5 displays Oracle Linux 5: REJECTED',
        oracle: [{ kind: 'appears', target: '', expected: 'Oracle Linux 5: REJECTED' }],
      },
    ],
  },
  bindings: {
    cases: [
      {
        scenario: 'Check unsupported Oracle Linux major version 5',
        path: '/index.html',
        steps: [{ op: 'click', target: '#check-ol5-btn' }],
      },
    ],
  },
  graderJs: `${serverHelper()}
let score = 0
try {
  const page = await browser.newPage()
  await page.goto(\`http://127.0.0.1:\${port}/index.html\`, { waitUntil: 'domcontentloaded' })
  await page.click('#check-supported-btn')
  const ok = await page.evaluate(() => {
    const s = window.__olResults.standard
    return Boolean(s && s.v6 && s.v7 && s.v8 && s.v9 && !s.v10)
  })
  if (ok) score = 1.0
} finally { await browser.close(); server.close() }
const result = { osworld_v21_score: score }
writeFileSync(outJson, JSON.stringify(result, null, 2))
process.stdout.write(JSON.stringify(result, null, 2))
`,
})

console.log('Successfully prepared all 23 SWE-bench Pro V2 BLE C3 tasks under runs/ble-pilot/tasks-swe23/')
