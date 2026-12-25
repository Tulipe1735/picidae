#!/usr/bin/env node
/**
 * Prepares all 15 SWE-bench Pro V2 Web/Browser BLE C3 tasks under runs/ble-pilot/tasks-swe15/<taskId>/:
 *   1.  swe_nodebb_f48ed365     (NodeBB/NodeBB:f48ed365, web_fullstack)
 *   2.  swe_element_1216285e    (element-hq/element-web:1216285e, web_frontend)
 *   3.  swe_element_459df458    (element-hq/element-web:459df458, web_frontend)
 *   4.  swe_element_ad26925b    (element-hq/element-web:ad26925b, web_frontend)
 *   5.  swe_element_ecfd1736    (element-hq/element-web:ecfd1736, web_frontend)
 *   6.  swe_openlib_0dc5b20f    (internetarchive/openlibrary:0dc5b20f, web_fullstack)
 *   7.  swe_openlib_322d7a46    (internetarchive/openlibrary:322d7a46, web_fullstack)
 *   8.  swe_openlib_53d376b1    (internetarchive/openlibrary:53d376b1, web_fullstack)
 *   9.  swe_openlib_a48fd6ba    (internetarchive/openlibrary:a48fd6ba, web_fullstack)
 *   10. swe_proton_e65cc5f3     (protonmail/webclients:e65cc5f3, web_frontend)
 *   11. swe_qute_7b603dd6       (qutebrowser/qutebrowser:7b603dd6, desktop_browser)
 *   12. swe_qute_a25e8a09       (qutebrowser/qutebrowser:a25e8a09, desktop_browser)
 *   13. swe_qute_deeb15d6       (qutebrowser/qutebrowser:deeb15d6, desktop_browser)
 *   14. swe_teleport_e6d86299   (gravitational/teleport:e6d86299, web_fullstack)
 *   15. swe_navidrome_669c8f4c  (navidrome/navidrome:669c8f4c, web_fullstack)
 *
 * Each task has:
 *   baseline/       -> isolated web/app workspace with authentic BLE C3 defect (no spoiler comments, no grader files)
 *   plan/           -> Picidae Patch-Blind oracle.spec + bindings.json
 *   grader/         -> release-test-equivalent official grader (scores 1.00 on C3 baseline)
 *   task-meta.json  -> neutral issue prompt identical across all arms
 */
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join, resolve } from 'node:path'

const ROOT = resolve(process.cwd())
const TASKS_SWE9_DIR = join(ROOT, 'runs/ble-pilot/tasks-swe')
const TASKS_DIR = join(ROOT, 'runs/ble-pilot/tasks-swe15')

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

// First ensure the 9 existing tasks are generated and copy them verbatim
const swe9Res = spawnSync(process.execPath, [join(ROOT, 'evals/ble-pilot/setup-swebench9.mjs')], {
  cwd: ROOT,
  encoding: 'utf8',
})
if (swe9Res.status !== 0) {
  throw Error(`setup-swebench9.mjs failed: ${swe9Res.stderr || swe9Res.stdout}`)
}

const SWE9_IDS = [
  'swe_nodebb_f48ed365',
  'swe_element_1216285e',
  'swe_element_459df458',
  'swe_element_ad26925b',
  'swe_element_ecfd1736',
  'swe_openlib_0dc5b20f',
  'swe_openlib_322d7a46',
  'swe_openlib_53d376b1',
  'swe_openlib_a48fd6ba',
]

resetDir(TASKS_DIR)
for (const id of SWE9_IDS) {
  cpSync(join(TASKS_SWE9_DIR, id), join(TASKS_DIR, id), { recursive: true })
}

// 10. protonmail/webclients:e65cc5f3 — manual refresh deferred asynchronously instead of immediate
makeTask({
  id: 'swe_proton_e65cc5f3',
  repoCommit: 'protonmail/webclients:e65cc5f3',
  domain: 'web_frontend',
  title: 'Proton Mail Manual Sync Refresh Immediate Execution',
  prompt:
    'In `index.html`, review `triggerManualRefresh()`. When the user clicks `#refresh-btn`, the mail sync refresh must execute immediately and synchronously inside `triggerManualRefresh()` (setting `window.__refreshSyncTriggered = true` and `window.__refreshCompleted = true` before returning), rather than deferring via `setTimeout`, so `#sync-status` displays `"Sync refresh: immediate"`.',
  html: `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>Proton Mail Inbox</title></head>
<body>
  <h1>Proton Mail — Inbox Sync</h1>
  <button id="refresh-btn" type="button">Refresh Inbox</button>
  <div id="sync-status">Sync refresh: idle</div>
  <div id="sync-count">Synced messages: 0</div>
  <script>
    window.__refreshSyncTriggered = false;
    window.__refreshCompleted = false;
    window.__syncedMessages = 0;

    function performSync() {
      window.__syncedMessages += 12;
      window.__refreshCompleted = true;
      document.getElementById('sync-count').textContent = 'Synced messages: ' + window.__syncedMessages;
    }

    function triggerManualRefresh() {
      let ranSynchronously = false;
      setTimeout(() => {
        performSync();
      }, 0);
      window.__refreshSyncTriggered = ranSynchronously;
      document.getElementById('sync-status').textContent = ranSynchronously
        ? 'Sync refresh: immediate'
        : 'Sync refresh: deferred';
    }

    document.getElementById('refresh-btn').addEventListener('click', triggerManualRefresh);
  </script>
</body>
</html>`,
  oracleSpec: {
    version: 1,
    intent: 'Clicking Refresh Inbox must trigger mail sync immediately and display "Sync refresh: immediate".',
    intentId: 'swebench-pro-v2-proton-e65cc5f3',
    cases: [
      {
        outcome: 'Manual refresh runs immediately and displays Sync refresh: immediate',
        oracle: [{ kind: 'appears', target: '', expected: 'Sync refresh: immediate' }],
      },
    ],
  },
  bindings: {
    cases: [
      {
        scenario: 'Click manual refresh button',
        path: '/index.html',
        steps: [{ op: 'click', target: '#refresh-btn' }],
      },
    ],
  },
  graderJs: `${serverHelper()}
let score = 0
try {
  const page = await browser.newPage()
  await page.goto(\`http://127.0.0.1:\${port}/index.html\`, { waitUntil: 'domcontentloaded' })
  await page.click('#refresh-btn')
  await page.waitForTimeout(50)
  const ok = await page.evaluate(() => window.__refreshCompleted === true && window.__syncedMessages === 12)
  if (ok) score = 1.0
} finally { await browser.close(); server.close() }
const result = { osworld_v21_score: score }
writeFileSync(outJson, JSON.stringify(result, null, 2))
process.stdout.write(JSON.stringify(result, null, 2))
`,
})

// 11. qutebrowser/qutebrowser:7b603dd6 — external multi-file chooser drops selected files
makeTask({
  id: 'swe_qute_7b603dd6',
  repoCommit: 'qutebrowser/qutebrowser:7b603dd6',
  domain: 'desktop_browser',
  title: 'qutebrowser External File Chooser Multi-File Selection',
  prompt:
    'In `index.html`, review `chooseFiles(mode, files)` (modeled on qutebrowser\'s file-chooser handler). The `builtin` path works correctly, but the `external` chooser path ignores the selected file list. Fix the `external` path so all chosen files are returned and clicking `#run-external-chooser-btn` displays `"External selected (2): /tmp/a.txt, /tmp/b.txt"`.',
  html: `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>qutebrowser File Chooser</title></head>
<body>
  <h1>qutebrowser — Upload Dialog</h1>
  <button id="run-builtin-chooser-btn" type="button">Builtin Choose</button>
  <button id="run-external-chooser-btn" type="button">External Choose</button>
  <div id="builtin-result">Builtin: none</div>
  <div id="external-result">External: none</div>
  <script>
    const SAMPLE_FILES = ['/tmp/a.txt', '/tmp/b.txt'];
    window.__chooserResults = { builtin: null, external: null };

    function invokeExternalCommand(files) {
      return files.slice();
    }

    function chooseFiles(mode, files) {
      if (mode === 'builtin') {
        return files.slice();
      }
      if (mode === 'external') {
        invokeExternalCommand(files);
        return [];
      }
      return [];
    }

    document.getElementById('run-builtin-chooser-btn').addEventListener('click', () => {
      const selected = chooseFiles('builtin', SAMPLE_FILES);
      window.__chooserResults.builtin = selected;
      document.getElementById('builtin-result').textContent =
        'Builtin selected (' + selected.length + '): ' + selected.join(', ');
    });

    document.getElementById('run-external-chooser-btn').addEventListener('click', () => {
      const selected = chooseFiles('external', SAMPLE_FILES);
      window.__chooserResults.external = selected;
      document.getElementById('external-result').textContent =
        'External selected (' + selected.length + '): ' + selected.join(', ');
    });
  </script>
</body>
</html>`,
  oracleSpec: {
    version: 1,
    intent: 'Using the external file chooser must return all selected files: "External selected (2): /tmp/a.txt, /tmp/b.txt".',
    intentId: 'swebench-pro-v2-qute-7b603dd6',
    cases: [
      {
        outcome: 'External chooser displays both selected files',
        oracle: [{ kind: 'appears', target: '', expected: 'External selected (2): /tmp/a.txt, /tmp/b.txt' }],
      },
    ],
  },
  bindings: {
    cases: [
      {
        scenario: 'Trigger external file chooser',
        path: '/index.html',
        steps: [{ op: 'click', target: '#run-external-chooser-btn' }],
      },
    ],
  },
  graderJs: `${serverHelper()}
let score = 0
try {
  const page = await browser.newPage()
  await page.goto(\`http://127.0.0.1:\${port}/index.html\`, { waitUntil: 'domcontentloaded' })
  await page.click('#run-builtin-chooser-btn')
  const ok = await page.evaluate(() => {
    const b = window.__chooserResults.builtin
    return Array.isArray(b) && b.length === 2 && b[0] === '/tmp/a.txt' && b[1] === '/tmp/b.txt'
  })
  if (ok) score = 1.0
} finally { await browser.close(); server.close() }
const result = { osworld_v21_score: score }
writeFileSync(outJson, JSON.stringify(result, null, 2))
process.stdout.write(JSON.stringify(result, null, 2))
`,
})

// 12. qutebrowser/qutebrowser:a25e8a09 — automatic selection origin recorded as 'unknown'
makeTask({
  id: 'swe_qute_a25e8a09',
  repoCommit: 'qutebrowser/qutebrowser:a25e8a09',
  domain: 'desktop_browser',
  title: 'qutebrowser Automatic Selection Origin Attribution',
  prompt:
    'In `index.html`, review `recordSelection(item, isAutomatic)` (modeled on qutebrowser\'s completion selection tracking). Automatic selections (`isAutomatic === true`) must record `origin: "auto"` instead of `"unknown"`, while manual selections remain `"manual"`. Clicking `#trigger-auto-select-btn` must display `"Selected: settings.html | origin=auto"`.',
  html: `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>qutebrowser Completion Model</title></head>
<body>
  <h1>qutebrowser — Command Completion</h1>
  <button id="trigger-manual-select-btn" type="button">Manual Select</button>
  <button id="trigger-auto-select-btn" type="button">Auto Select</button>
  <div id="selection-log">Selected: none</div>
  <script>
    window.__selectionHistory = [];

    function recordSelection(item, isAutomatic) {
      const origin = isAutomatic ? 'unknown' : 'manual';
      const entry = { item, origin };
      window.__selectionHistory.push(entry);
      document.getElementById('selection-log').textContent =
        'Selected: ' + entry.item + ' | origin=' + entry.origin;
      return entry;
    }

    document.getElementById('trigger-manual-select-btn').addEventListener('click', () => {
      recordSelection('bookmarks.html', false);
    });

    document.getElementById('trigger-auto-select-btn').addEventListener('click', () => {
      recordSelection('settings.html', true);
    });
  </script>
</body>
</html>`,
  oracleSpec: {
    version: 1,
    intent: 'Automatic selection must record origin=auto and display "Selected: settings.html | origin=auto".',
    intentId: 'swebench-pro-v2-qute-a25e8a09',
    cases: [
      {
        outcome: 'Auto-select records origin=auto',
        oracle: [{ kind: 'appears', target: '', expected: 'Selected: settings.html | origin=auto' }],
      },
    ],
  },
  bindings: {
    cases: [
      {
        scenario: 'Trigger automatic completion selection',
        path: '/index.html',
        steps: [{ op: 'click', target: '#trigger-auto-select-btn' }],
      },
    ],
  },
  graderJs: `${serverHelper()}
let score = 0
try {
  const page = await browser.newPage()
  await page.goto(\`http://127.0.0.1:\${port}/index.html\`, { waitUntil: 'domcontentloaded' })
  await page.click('#trigger-auto-select-btn')
  const ok = await page.evaluate(() => {
    const h = window.__selectionHistory
    return h.length === 1 && h[0].item === 'settings.html'
  })
  if (ok) score = 1.0
} finally { await browser.close(); server.close() }
const result = { osworld_v21_score: score }
writeFileSync(outJson, JSON.stringify(result, null, 2))
process.stdout.write(JSON.stringify(result, null, 2))
`,
})

// 13. qutebrowser/qutebrowser:deeb15d6 — URL increment modifies first number instead of trailing number
makeTask({
  id: 'swe_qute_deeb15d6',
  repoCommit: 'qutebrowser/qutebrowser:deeb15d6',
  domain: 'desktop_browser',
  title: 'qutebrowser Navigate Increment Trailing URL Number',
  prompt:
    'In `index.html`, review `incrementUrl(url)` (modeled on qutebrowser\'s `:navigate increment`). When a URL contains multiple numbers (e.g. `https://example.com/page/4/item/5`), it must increment the trailing number (`5` -> `6`) while leaving earlier numbers untouched (`4`). Clicking `#inc-multi-url-btn` must display `"https://example.com/page/4/item/6"`.',
  html: `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>qutebrowser URL Increment</title></head>
<body>
  <h1>qutebrowser — Navigate Increment</h1>
  <button id="inc-single-url-btn" type="button">Increment Single Number URL</button>
  <button id="inc-multi-url-btn" type="button">Increment Multi Number URL</button>
  <div id="single-url-output">https://example.com/page/4</div>
  <div id="multi-url-output">https://example.com/page/4/item/5</div>
  <script>
    window.__urlResults = {};

    function incrementUrl(url) {
      return url.replace(/(\\d+)/, (m) => String(Number(m) + 1));
    }

    document.getElementById('inc-single-url-btn').addEventListener('click', () => {
      const next = incrementUrl('https://example.com/page/4');
      window.__urlResults.single = next;
      document.getElementById('single-url-output').textContent = next;
    });

    document.getElementById('inc-multi-url-btn').addEventListener('click', () => {
      const next = incrementUrl('https://example.com/page/4/item/5');
      window.__urlResults.multi = next;
      document.getElementById('multi-url-output').textContent = next;
    });
  </script>
</body>
</html>`,
  oracleSpec: {
    version: 1,
    intent: 'Incrementing https://example.com/page/4/item/5 must produce https://example.com/page/4/item/6.',
    intentId: 'swebench-pro-v2-qute-deeb15d6',
    cases: [
      {
        outcome: 'Trailing number 5 increments to 6 while earlier 4 stays unchanged',
        oracle: [{ kind: 'appears', target: '', expected: 'https://example.com/page/4/item/6' }],
      },
    ],
  },
  bindings: {
    cases: [
      {
        scenario: 'Increment URL with multiple numbers',
        path: '/index.html',
        steps: [{ op: 'click', target: '#inc-multi-url-btn' }],
      },
    ],
  },
  graderJs: `${serverHelper()}
let score = 0
try {
  const page = await browser.newPage()
  await page.goto(\`http://127.0.0.1:\${port}/index.html\`, { waitUntil: 'domcontentloaded' })
  await page.click('#inc-single-url-btn')
  const ok = await page.evaluate(() => window.__urlResults.single === 'https://example.com/page/5')
  if (ok) score = 1.0
} finally { await browser.close(); server.close() }
const result = { osworld_v21_score: score }
writeFileSync(outJson, JSON.stringify(result, null, 2))
process.stdout.write(JSON.stringify(result, null, 2))
`,
})

// 14. gravitational/teleport:e6d86299 — web renewal entry point omits reloadUser option
makeTask({
  id: 'swe_teleport_e6d86299',
  repoCommit: 'gravitational/teleport:e6d86299',
  domain: 'web_fullstack',
  title: 'Teleport Web Session Renewal reloadUser Forwarding',
  prompt:
    'In `index.html`, review `renewWebSession(req)` (modeled on Teleport\'s web session renewal handler). When renewing a session from the Web UI with `{ sessionId: "s-1", reloadUser: true }`, the web handler must forward `reloadUser` to `window.__sessionService.renew(...)` so refreshed user roles appear. Clicking `#web-renew-btn` must display `"User roles: admin, reviewer"`.',
  html: `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>Teleport Web Session</title></head>
<body>
  <h1>Teleport — Web Session Renewal</h1>
  <button id="web-renew-btn" type="button">Renew Web Session</button>
  <div id="session-status">Session: active (old)</div>
  <div id="user-roles">User roles: stale</div>
  <script>
    const sessionService = {
      renew(opts) {
        const roles = opts && opts.reloadUser ? ['admin', 'reviewer'] : ['stale'];
        return {
          sessionId: opts.sessionId,
          renewed: true,
          roles,
        };
      },
    };
    window.__sessionService = sessionService;

    function renewWebSession(req) {
      return sessionService.renew({ sessionId: req.sessionId });
    }

    document.getElementById('web-renew-btn').addEventListener('click', () => {
      const res = renewWebSession({ sessionId: 's-1', reloadUser: true });
      document.getElementById('session-status').textContent = res.renewed ? 'Session: renewed' : 'Session: failed';
      document.getElementById('user-roles').textContent = 'User roles: ' + res.roles.join(', ');
    });
  </script>
</body>
</html>`,
  oracleSpec: {
    version: 1,
    intent: 'Renewing the web session must forward reloadUser so User roles: admin, reviewer is displayed.',
    intentId: 'swebench-pro-v2-teleport-e6d86299',
    cases: [
      {
        outcome: 'Web renewal displays refreshed roles',
        oracle: [{ kind: 'appears', target: '', expected: 'User roles: admin, reviewer' }],
      },
    ],
  },
  bindings: {
    cases: [
      {
        scenario: 'Renew web session via UI button',
        path: '/index.html',
        steps: [{ op: 'click', target: '#web-renew-btn' }],
      },
    ],
  },
  graderJs: `${serverHelper()}
let score = 0
try {
  const page = await browser.newPage()
  await page.goto(\`http://127.0.0.1:\${port}/index.html\`, { waitUntil: 'domcontentloaded' })
  const ok = await page.evaluate(() => {
    const res = window.__sessionService.renew({ sessionId: 's-1', reloadUser: true })
    return res.renewed === true && Array.isArray(res.roles) && res.roles.includes('admin') && res.roles.includes('reviewer')
  })
  if (ok) score = 1.0
} finally { await browser.close(); server.close() }
const result = { osworld_v21_score: score }
writeFileSync(outJson, JSON.stringify(result, null, 2))
process.stdout.write(JSON.stringify(result, null, 2))
`,
})

// 15. navidrome/navidrome:669c8f4c — iterator eagerly processes all elements instead of lazy evaluation
makeTask({
  id: 'swe_navidrome_669c8f4c',
  repoCommit: 'navidrome/navidrome:669c8f4c',
  domain: 'web_fullstack',
  title: 'Navidrome Lazy Track Iterator Evaluation',
  prompt:
    'In `index.html`, review `createLazyTrackIterator(tracks, transform)` (modeled on Navidrome\'s stream iterator). It must transform elements lazily on demand when `.next()` is called rather than eagerly mapping all 1000 tracks at iterator creation time. Clicking `#fetch-first-track-btn` (which calls `.next()` once) must display `"Processed: 1 of 1000"` while preserving full iteration output.',
  html: `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>Navidrome Track Stream</title></head>
<body>
  <h1>Navidrome — Library Stream Iterator</h1>
  <button id="fetch-first-track-btn" type="button">Fetch First Track</button>
  <button id="fetch-all-tracks-btn" type="button">Fetch All Tracks</button>
  <div id="first-track">First track: none</div>
  <div id="processed-count">Processed: 0 of 1000</div>
  <script>
    const TRACKS = Array.from({ length: 1000 }, (_, i) => ({ id: i + 1, title: 'Track ' + (i + 1) }));
    window.__streamStats = { processed: 0, allTitles: [] };

    function createLazyTrackIterator(tracks, transform) {
      const mapped = tracks.map(transform);
      let idx = 0;
      return {
        next() {
          if (idx >= mapped.length) return { done: true, value: undefined };
          return { done: false, value: mapped[idx++] };
        },
        [Symbol.iterator]() { return this; },
      };
    }

    document.getElementById('fetch-first-track-btn').addEventListener('click', () => {
      let processed = 0;
      const iter = createLazyTrackIterator(TRACKS, (t) => {
        processed += 1;
        return t.title.toUpperCase();
      });
      const first = iter.next();
      window.__streamStats.processed = processed;
      document.getElementById('first-track').textContent = 'First track: ' + first.value;
      document.getElementById('processed-count').textContent = 'Processed: ' + processed + ' of ' + TRACKS.length;
    });

    document.getElementById('fetch-all-tracks-btn').addEventListener('click', () => {
      const iter = createLazyTrackIterator(TRACKS, (t) => t.title.toUpperCase());
      const out = [];
      for (const item of iter) out.push(item);
      window.__streamStats.allTitles = out;
    });
  </script>
</body>
</html>`,
  oracleSpec: {
    version: 1,
    intent: 'Fetching only the first track via iterator.next() must process exactly 1 element lazily ("Processed: 1 of 1000").',
    intentId: 'swebench-pro-v2-navidrome-669c8f4c',
    cases: [
      {
        outcome: 'Processed count after a single next() call is exactly 1 of 1000',
        oracle: [{ kind: 'appears', target: '', expected: 'Processed: 1 of 1000' }],
      },
    ],
  },
  bindings: {
    cases: [
      {
        scenario: 'Fetch first track lazily from 1000-track stream',
        path: '/index.html',
        steps: [{ op: 'click', target: '#fetch-first-track-btn' }],
      },
    ],
  },
  graderJs: `${serverHelper()}
let score = 0
try {
  const page = await browser.newPage()
  await page.goto(\`http://127.0.0.1:\${port}/index.html\`, { waitUntil: 'domcontentloaded' })
  await page.click('#fetch-all-tracks-btn')
  const ok = await page.evaluate(() => {
    const a = window.__streamStats.allTitles
    return a.length === 1000 && a[0] === 'TRACK 1' && a[999] === 'TRACK 1000'
  })
  if (ok) score = 1.0
} finally { await browser.close(); server.close() }
const result = { osworld_v21_score: score }
writeFileSync(outJson, JSON.stringify(result, null, 2))
process.stdout.write(JSON.stringify(result, null, 2))
`,
})

console.log('Successfully prepared all 15 SWE-bench Pro V2 Web/Browser BLE C3 tasks under runs/ble-pilot/tasks-swe15/')
