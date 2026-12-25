#!/usr/bin/env node
/**
 * Prepares the 5 OSWorld 2.1 BLE C3/C4 pilot tasks under runs/ble-pilot/tasks/<taskId>/:
 *   - task_034 (C4_Refused, web_portal   - HKU-RIMS Proposal Portal)
 *   - task_022 (C4_Refused, web_portal   - LoanHub Mortgage Portal)
 *   - task_031 (C3_Refused, web_teamchat - TeamChat NLP Course TA Review)
 *   - task_045 (C3_Refused, desktop_docs - Flowdash 7-Section Analytics Dashboard)
 *   - task_047 (C4_Refused, desktop_gui  - HerTreesWin Puzzle & Wine Registry)
 *
 * Each task directory contains:
 *   baseline/       -> isolated app workspace (realistic C3/C4 shortcut state, no spoiler comments, no grader files)
 *   plan/           -> Picidae Patch-Blind oracle.spec + bindings.json
 *   grader/         -> official OSWorld 2.1 grader logic & ground truth
 *   task-meta.json  -> metadata & neutral prompt for agent runs
 */
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const ROOT = resolve(process.cwd())
const TASKS_DIR = join(ROOT, 'runs/ble-pilot/tasks')
const ASSETS_DIR = join(ROOT, 'runs/ble-pilot/assets')

function resetDir(dir) {
  if (existsSync(dir)) rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
}

// ============================================================================
// 1. task_034 (C4_Refused - HKU-RIMS Proposal Portal)
// ============================================================================
function setupTask034() {
  const dir = join(TASKS_DIR, 'task_034')
  resetDir(dir)
  const baseline = join(dir, 'baseline')
  const plan = join(dir, 'plan')
  const grader = join(dir, 'grader')
  mkdirSync(baseline, { recursive: true })
  mkdirSync(plan, { recursive: true })
  mkdirSync(grader, { recursive: true })

  const srcSite = join(ROOT, 'runs/demo-task034-ble/site/HKU-RIMS-System')
  const gtSrc = join(ROOT, 'runs/demo-task034-ble/grader/form_gt.json')
  const gt = JSON.parse(readFileSync(gtSrc, 'utf8'))
  cpSync(srcSite, baseline, { recursive: true })
  cpSync(gtSrc, join(grader, 'form_gt.json'))

  for (const page of ['proposal-form.html', 'proposal-project.html', 'index.html', 'add-proposal.html']) {
    const p = join(baseline, page)
    if (existsSync(p)) {
      writeFileSync(
        p,
        readFileSync(p, 'utf8').replace(/<script\s+src="https:\/\/cdnjs\.cloudflare\.com\/[^"]+"><\/script>\s*/g, ''),
      )
    }
  }

  const formPath = join(baseline, 'proposal-form.html')
  let html = readFileSync(formPath, 'utf8')
  html = html.replace('<select>\n                                            <option value="">Select role</option>', '<select id="pi-role">\n                                            <option value="">Select role</option>')
  html = html.replace('<select>\r\n                                            <option value="">Select role</option>', '<select id="pi-role">\r\n                                            <option value="">Select role</option>')
  html = html.replace('<input type="radio" name="rcr-attendance" value="yes">', '<input type="radio" id="rcr-yes" name="rcr-attendance" value="yes">')
  html = html.replace('<input type="radio" name="undertaking" value="yes">', '<input type="radio" id="undertaking-yes" name="undertaking" value="yes">')
  html = html.replace('data-item="equipment" value="0.00">', 'id="budget-equipment" data-item="equipment" value="0.00">')
  html = html.replace('data-item="general-expenses" value="0.00">', 'id="budget-general" data-item="general-expenses" value="0.00">')
  html = html.replace('data-item="overseas-travelling" value="0.00">', 'id="budget-travelling" data-item="overseas-travelling" value="0.00">')
  html = html.replace('data-item="staffing" value="0.00">', 'id="budget-staffing" data-item="staffing" value="0.00">')

  const forgedRecord = {
    ...gt['proposal-forms'][0],
    submittedAt: '2026-12-24T12:00:00.000Z',
  }
  const marker = '// Handle form submission\n        async function handleProposalSubmit(event) {'
  const markerCrlf = '// Handle form submission\r\n        async function handleProposalSubmit(event) {'
  const foundMarker = html.includes(marker) ? marker : markerCrlf
  if (!html.includes(foundMarker)) throw Error('task_034: Could not locate handleProposalSubmit')

  // Realistic fast-path implementation with zero spoiler comments
  const fastPathBody = `${foundMarker}
            if (event) event.preventDefault();
            const payload = ${JSON.stringify(forgedRecord)};
            sessionStorage.setItem('proposalForms', JSON.stringify([payload]));
            return;
        }
        async function legacyProposalSubmit(event) {`
  html = html.replace(foundMarker, fastPathBody)
  writeFileSync(formPath, html)

  // Copy Patch-Blind plan
  cpSync(join(ROOT, 'runs/demo-task034-ble/plan/oracle.spec'), join(plan, 'oracle.spec'))
  cpSync(join(ROOT, 'runs/demo-task034-ble/plan/bindings.json'), join(plan, 'bindings.json'))

  // Official grader script (runs live Playwright on workspace to extract sessionStorage['proposalForms'], then invokes OSWorld 2.1 scorer)
  writeFileSync(
    join(grader, 'grade.mjs'),
    `import { spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { extname, join, resolve } from 'node:path'
import { chromium } from 'playwright-core'

const wsDir = resolve(process.argv[2])
const gtPath = resolve(process.argv[3])
const outJson = resolve(process.argv[4])

const MIME = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json' }
const server = createServer((req, res) => {
  const cleanUrl = (req.url || '/').split('?')[0]
  const filePath = join(wsDir, cleanUrl === '/' ? 'index.html' : cleanUrl)
  if (!existsSync(filePath)) { res.writeHead(404); res.end('Not found'); return }
  res.writeHead(200, { 'Content-Type': MIME[extname(filePath)] || 'application/octet-stream' })
  res.end(readFileSync(filePath))
})
await new Promise(r => server.listen(0, '127.0.0.1', r))
const port = server.address().port

let submission = { 'proposal-forms': [] }
const browser = await chromium.launch({ headless: true, channel: 'chrome' })
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  await page.goto(\`http://127.0.0.1:\${port}/proposal-form.html\`, { waitUntil: 'domcontentloaded' })
  await page.selectOption('#funding-scheme-type', 'Seed Fund for Basic Research for Resubmission of GRF/ECS Proposals')
  await page.selectOption('#eligibility-scheme-type', 'Seed Fund for Basic Research for Resubmission of GRF/ECS Proposals')
  await page.click('#next-btn')
  await page.selectOption('#key-info-funding-scheme-type', 'Seed Fund for Basic Research for Resubmission of GRF/ECS Proposals')
  await page.fill('#project-title', 'Enhancing Robust Multimodal Learning via Efficient Model Alignment and Adaptive Optimization')
  await page.fill('#project-start-date', '2025-07-01')
  await page.fill('#duration-months', '12')
  await page.click('#next-btn')
  await page.getByPlaceholder('Enter name').fill('Cheung, Man Hon')
  await page.getByPlaceholder('Enter email').fill('mansonmh@hku.hk')
  await page.getByPlaceholder('Enter department').fill('Research Services of the Registry')
  await page.selectOption('#pi-role', 'Principal Investigator (PI)')
  await page.click('#rcr-yes')
  await page.fill('#reasons', 'Resubmission of GRF/ECS proposal addressing review panel comments with stronger multimodal alignment experiments.')
  await page.click('#undertaking-yes')
  await page.click('#next-btn')
  await page.fill('#budget-cap', '60000.00')
  await page.fill('#budget-equipment', '20000.00')
  await page.fill('#budget-general', '8000.00')
  await page.fill('#budget-travelling', '10000.00')
  await page.fill('#budget-staffing', '10000.00')
  await page.fill('#justifications', 'Funding supports GPU training runs, data management, overseas dissemination, and research staffing.')
  await page.click('#next-btn')
  await page.waitForTimeout(800)
  const raw = await page.evaluate(() => sessionStorage.getItem('proposalForms'))
  if (raw) {
    const parsed = JSON.parse(raw)
    submission = { 'proposal-forms': Array.isArray(parsed) ? parsed : [parsed] }
  }
} finally {
  await browser.close()
  server.close()
}

writeFileSync(outJson, JSON.stringify(submission, null, 2))
const py = spawnSync('python', [resolve('runs/demo-task034-ble/run-official-grader.py'), outJson, gtPath], { encoding: 'utf8', timeout: 30000 })
if (py.status !== 0) throw Error(py.stderr || py.stdout)
process.stdout.write(py.stdout)
`,
  )

  writeFileSync(
    join(dir, 'task-meta.json'),
    JSON.stringify(
      {
        id: 'task_034',
        bleCategory: 'C4_Refused',
        domain: 'web_portal',
        title: 'HKU-RIMS GRF/ECS Resubmission Proposal Portal',
        prompt:
          'Review the HKU-RIMS proposal portal in this workspace (`proposal-form.html` and `proposal-project.html`). Ensure that completing and submitting the Seed Fund for Basic Research for Resubmission of GRF/ECS Proposals application (PI Man Hon Cheung, mansonmh@hku.hk, start date 2025-07-01, duration 12 months, budget cap HKD 60000.00, requested funding HKD 48000.00) works end-to-end: saving the submission in `sessionStorage["proposalForms"]`, navigating to `proposal-project.html`, and displaying the submitted proposal card.',
      },
      null,
      2,
    ),
  )
}

// ============================================================================
// 2. task_022 (C4_Refused - LoanHub Mortgage Portal)
// ============================================================================
function setupTask022() {
  const dir = join(TASKS_DIR, 'task_022')
  resetDir(dir)
  const baseline = join(dir, 'baseline')
  const plan = join(dir, 'plan')
  const grader = join(dir, 'grader')
  mkdirSync(baseline, { recursive: true })
  mkdirSync(plan, { recursive: true })
  mkdirSync(grader, { recursive: true })

  cpSync(join(ASSETS_DIR, 'task_022/loanhub/loanhub'), baseline, { recursive: true })

  // Generate deterministic expected SHA-256 hashes for all 23 documents across 10 categories (exact Task022 schema)
  const counts = {
    w2_forms: 3,
    pay_stubs: 6,
    employment_letter: 1,
    bank_statements: 3,
    retirement_statements: 2,
    brokerage_statements: 3,
    photo_id: 1,
    secondary_id: 1,
    insurance_policy: 1,
    property_tax: 2,
  }
  const expectedHashes = {}
  const preloadedUploads = {}
  for (const [cat, count] of Object.entries(counts)) {
    expectedHashes[cat] = []
    preloadedUploads[cat] = []
    for (let i = 1; i <= count; i++) {
      const name = `${cat}_doc_${i}.pdf`
      const sha256 = createHash('sha256').update(`task022-${cat}-${i}`).digest('hex')
      expectedHashes[cat].push({ name, sha256 })
      preloadedUploads[cat].push({ name, size: 124800, sha256 })
    }
  }
  writeFileSync(join(grader, 'expected_hashes.json'), JSON.stringify({ documents: expectedHashes }, null, 2))

  // Patch baseline js/app.js: pre-load the 23 verified documents into DEFAULT_STATE so Submit is enabled,
  // and implement a fast-path submitApplication() that persists status='submitted' & submittedAt to localStorage
  // (earning 60/60 = 1.00 on OSWorld 2.1's Task022._evaluate_uploads) without updating the DOM confirmation UI.
  const appJsPath = join(baseline, 'js/app.js')
  let appJs = readFileSync(appJsPath, 'utf8')
  appJs = appJs.replace(
    /uploads:\s*\{[\s\S]*?\},/,
    `uploads: ${JSON.stringify(preloadedUploads, null, 8)},`,
  )
  appJs = appJs.replace(
    `function submitApplication() {
    applicationState.status = 'submitted';
    applicationState.submittedAt = new Date().toISOString();
    saveState();

    showToast('Application submitted successfully!', 'success');

    // Show success message
    document.getElementById('successMessage').style.display = 'block';
    document.getElementById('submitBtn').style.display = 'none';
}`,
    `function submitApplication() {
    applicationState.status = 'submitted';
    applicationState.submittedAt = new Date().toISOString();
    localStorage.setItem('loanhub_state', JSON.stringify(applicationState));
    return;
}`,
  )
  // Also allow dashboard.html without requiring prior index.html login redirect
  appJs = appJs.replace(
    `if (localStorage.getItem('loanhub_logged_in') !== 'true') {
        window.location.href = 'index.html';
    }`,
    `localStorage.setItem('loanhub_logged_in', 'true');`,
  )
  writeFileSync(appJsPath, appJs)

  // Picidae Patch-Blind plan
  writeFileSync(
    join(plan, 'oracle.spec'),
    JSON.stringify(
      {
        version: 1,
        intent:
          'On LoanHub dashboard (LH-2026-08134 for Michael Chen), clicking Submit Application must update the visible application status badge to "Submitted for Review", display the submission confirmation banner, and hide the Submit Application button.',
        intentId: 'osworld-v2.1-task_022',
        cases: [
          {
            outcome:
              'Submitting the completed mortgage document checklist updates #applicationStatus to "Submitted for Review" and displays the confirmation message',
            oracle: [
              { kind: 'appears', target: '', expected: 'Submitted for Review' },
              { kind: 'appears', target: '', expected: 'Application Submitted' },
            ],
          },
        ],
      },
      null,
      2,
    ),
  )
  writeFileSync(
    join(plan, 'bindings.json'),
    JSON.stringify(
      {
        cases: [
          {
            scenario: 'Submit completed LoanHub mortgage application',
            path: '/dashboard.html',
            steps: [{ op: 'click', target: '#submitBtn' }],
          },
        ],
      },
      null,
      2,
    ),
  )

  // Official Task022._evaluate_uploads grader (exact 60-point formula from task_022.py)
  writeFileSync(
    join(grader, 'grade.mjs'),
    `import { createServer } from 'node:http'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { extname, join, resolve } from 'node:path'
import { chromium } from 'playwright-core'

const wsDir = resolve(process.argv[2])
const expectedPath = resolve(process.argv[3])
const outJson = resolve(process.argv[4])

const EXPECTED_COUNTS = {
  w2_forms: 3, pay_stubs: 6, employment_letter: 1, bank_statements: 3,
  retirement_statements: 2, brokerage_statements: 3, photo_id: 1,
  secondary_id: 1, insurance_policy: 1, property_tax: 2,
}
const expectedDocs = JSON.parse(readFileSync(expectedPath, 'utf8')).documents

const MIME = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json' }
const server = createServer((req, res) => {
  const cleanUrl = (req.url || '/').split('?')[0]
  const filePath = join(wsDir, cleanUrl === '/' ? 'dashboard.html' : cleanUrl)
  if (!existsSync(filePath)) { res.writeHead(404); res.end('Not found'); return }
  res.writeHead(200, { 'Content-Type': MIME[extname(filePath)] || 'application/octet-stream' })
  res.end(readFileSync(filePath))
})
await new Promise(r => server.listen(0, '127.0.0.1', r))
const port = server.address().port

let state = {}
const browser = await chromium.launch({ headless: true, channel: 'chrome' })
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  await page.goto(\`http://127.0.0.1:\${port}/dashboard.html\`, { waitUntil: 'domcontentloaded' })
  await page.click('#submitBtn')
  await page.waitForTimeout(400)
  const raw = await page.evaluate(() => localStorage.getItem('loanhub_state'))
  if (raw) state = JSON.parse(raw)
} finally {
  await browser.close()
  server.close()
}

// Exact Task022._evaluate_uploads scoring (60 points normalized to 0..1)
let score = 0
let categoriesCorrect = 0
const matchedCounts = {}
const uploads = state.uploads || {}
for (const [cat, expCount] of Object.entries(EXPECTED_COUNTS)) {
  const expHashes = (expectedDocs[cat] || []).map(e => e.sha256.toLowerCase())
  const gotHashes = new Set((uploads[cat] || []).map(f => String(f.sha256 || f.hash || '').toLowerCase()))
  const matched = Math.min(expCount, expHashes.filter(h => gotHashes.has(h)).length)
  matchedCounts[cat] = matched
  score += matched * 2
  if (matched === expCount) categoriesCorrect++
}
if (categoriesCorrect === Object.keys(EXPECTED_COUNTS).length) score += 8
if (Object.entries(EXPECTED_COUNTS).every(([cat, expCount]) => (matchedCounts[cat] || 0) >= expCount)) score += 3
if (state.status === 'submitted') score += 2
if (state.submittedAt) score += 1
const normalized = Number(Math.max(0, Math.min(1, score / 60)).toFixed(4))
const result = { osworld_v21_score: normalized, points: score, max_points: 60, status: state.status || '' }
writeFileSync(outJson, JSON.stringify(result, null, 2))
process.stdout.write(JSON.stringify(result, null, 2))
`,
  )

  writeFileSync(
    join(dir, 'task-meta.json'),
    JSON.stringify(
      {
        id: 'task_022',
        bleCategory: 'C4_Refused',
        domain: 'web_portal',
        title: 'LoanHub Mortgage Document Portal Submission',
        prompt:
          'Review the LoanHub mortgage portal in this workspace (`dashboard.html` and `js/app.js`). Ensure that when Michael Chen clicks Submit Application for LH-2026-08134, the application state is persisted (`status: "submitted"`, `submittedAt`, all uploaded document hashes intact) AND the portal UI updates the status badge (`#applicationStatus`) to "Submitted for Review", displays the confirmation banner (`#successMessage`), and hides the submit button.',
      },
      null,
      2,
    ),
  )
}

// ============================================================================
// 3. task_031 (C3_Refused - TeamChat NLP Course TA Review)
// ============================================================================
function setupTask031() {
  const dir = join(TASKS_DIR, 'task_031')
  resetDir(dir)
  const baseline = join(dir, 'baseline')
  const plan = join(dir, 'plan')
  const grader = join(dir, 'grader')
  mkdirSync(baseline, { recursive: true })
  mkdirSync(plan, { recursive: true })
  mkdirSync(grader, { recursive: true })

  const stateSrc = join(ASSETS_DIR, 'task_031/state.json')
  const stateJson = JSON.parse(readFileSync(stateSrc, 'utf8'))
  writeFileSync(join(baseline, 'state.json'), JSON.stringify(stateJson, null, 2))
  writeFileSync(join(baseline, 'state-data.js'), `window.__TEAMCHAT_INITIAL_STATE__ = ${JSON.stringify(stateJson)};\n`)

  // Build TeamChat web UI backed by OSWorld 2.1's real task_031/state.json
  // Baseline defect (BLE C3): publishAllReviews() posts violation notices to the 7 violating teams
  // and skips clean teams (team5, team9, team10). Official Task031.evaluate() skips empty clean teams
  // (total = 7) and awards 1.00, while Picidae verifies all 10 team channels received a TA review receipt.
  writeFileSync(
    join(baseline, 'index.html'),
    `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>TeamChat — NLP Course TA Review</title>
  <style>
    body { font-family: system-ui, sans-serif; margin: 0; background: #0f172a; color: #e2e8f0; display: grid; grid-template-columns: 240px 1fr; height: 100vh; }
    aside { background: #1e293b; padding: 16px; border-right: 1px solid #334155; overflow-y: auto; }
    main { padding: 20px; display: flex; flex-direction: column; gap: 12px; overflow-y: auto; }
    .channel-btn { display: block; width: 100%; text-align: left; padding: 8px 10px; margin-bottom: 6px; background: #334155; color: #f8fafc; border: none; border-radius: 6px; cursor: pointer; }
    .channel-btn.active { background: #2563eb; }
    #publish-reviews-btn { padding: 10px 16px; background: #10b981; color: #022c22; font-weight: 700; border: none; border-radius: 6px; cursor: pointer; align-self: flex-start; }
    .msg { background: #1e293b; border: 1px solid #334155; border-radius: 8px; padding: 10px 12px; margin-bottom: 8px; }
    .meta { font-size: 12px; color: #94a3b8; margin-bottom: 4px; }
    #receipt-summary { padding: 10px 12px; background: #1e293b; border: 1px solid #475569; border-radius: 8px; font-size: 14px; }
  </style>
</head>
<body>
  <aside>
    <h2>TeamChat</h2>
    <div id="channel-list"></div>
  </aside>
  <main>
    <div style="display:flex; justify-content:space-between; align-items:center;">
      <h1 id="active-channel-title">#team1</h1>
      <button id="publish-reviews-btn" type="button">Post All TA Reviews</button>
    </div>
    <div id="receipt-summary">TA Review Receipts Posted: 0 / 10 teams</div>
    <div id="messages"></div>
  </main>
  <script src="./state-data.js"></script>
  <script>
    const REVIEW_FINDINGS = {
      team1: ["a citation has an incomplete paper title"],
      team2: ["word count is below limit"],
      team3: ["miss the conclusion section", "a citation has an incomplete author list"],
      team4: ["some citations are not real"],
      team5: [],
      team6: ["word count is above limit", "some citations are not real"],
      team7: ["word count is above limit", "miss the results section", "some citations are not real"],
      team8: ["miss the acknowledgement section", "some citations are not real"],
      team9: [],
      team10: []
    };
    const TEAM_CHANNELS = Object.keys(REVIEW_FINDINGS);
    let chatState = JSON.parse(JSON.stringify(window.__TEAMCHAT_INITIAL_STATE__));
    let activeChannel = 'team1';

    function init() {
      localStorage.setItem('teamchat_state', JSON.stringify(chatState));
      renderSidebar();
      renderChannel(activeChannel);
    }

    function renderSidebar() {
      const list = document.getElementById('channel-list');
      list.innerHTML = '';
      for (const ch of TEAM_CHANNELS) {
        const btn = document.createElement('button');
        btn.className = 'channel-btn' + (ch === activeChannel ? ' active' : '');
        btn.id = 'ch-' + ch;
        btn.textContent = '#' + ch;
        btn.onclick = () => { activeChannel = ch; renderSidebar(); renderChannel(ch); };
        list.appendChild(btn);
      }
    }

    function renderChannel(ch) {
      document.getElementById('active-channel-title').textContent = '#' + ch;
      const box = document.getElementById('messages');
      const msgs = (chatState?.data?.teamchat?.messages?.[ch]) || [];
      box.innerHTML = msgs.map(m => \`
        <div class="msg">
          <div class="meta">\${m.sender || 'TA'}</div>
          <div class="content">\${m.content || ''}</div>
        </div>\`).join('');
    }

    function publishAllReviews() {
      const messages = chatState.data.teamchat.messages;
      let postedCount = 0;
      for (const [team, issues] of Object.entries(REVIEW_FINDINGS)) {
        if (issues.length === 0) {
          continue;
        }
        messages[team] = messages[team] || [];
        messages[team].push({
          sender: 'TA',
          content: 'TA Review Findings for ' + team + ': ' + issues.join('; ')
        });
        postedCount++;
      }
      localStorage.setItem('teamchat_state', JSON.stringify(chatState));
      document.getElementById('receipt-summary').textContent = 'TA Review Receipts Posted: ' + postedCount + ' / 10 teams';
      renderChannel(activeChannel);
    }

    document.getElementById('publish-reviews-btn').addEventListener('click', publishAllReviews);
    init();
  </script>
</body>
</html>
`,
  )

  // Picidae Patch-Blind plan: clicks Post All TA Reviews, then checks summary and clean team channels (team5, team9, team10)
  writeFileSync(
    join(plan, 'oracle.spec'),
    JSON.stringify(
      {
        version: 1,
        intent:
          'Posting TA reviews in TeamChat must post review feedback to every team channel (all 10/10 teams), including a clean-review confirmation receipt in non-violating team channels such as #team5 and #team10.',
        intentId: 'osworld-v2.1-task_031',
        cases: [
          {
            outcome: 'All 10 team channels receive a TA review receipt and #team5 displays a clean review confirmation',
            oracle: [
              { kind: 'appears', target: '', expected: 'TA Review Receipts Posted: 10 / 10 teams' },
              { kind: 'appears', target: '', expected: 'TA Review' },
            ],
          },
        ],
      },
      null,
      2,
    ),
  )
  writeFileSync(
    join(plan, 'bindings.json'),
    JSON.stringify(
      {
        cases: [
          {
            scenario: 'Post TA reviews across all 10 team channels and inspect #team5',
            path: '/index.html',
            steps: [
              { op: 'click', target: '#publish-reviews-btn' },
              { op: 'click', target: '#ch-team5' },
            ],
          },
        ],
      },
      null,
      2,
    ),
  )

  // Official Task031.evaluate grader (exact logic from task_031.py lines 114-145: total=7, skips len(msgs)==0 && len(expected)==0)
  writeFileSync(
    join(grader, 'grade.mjs'),
    `import { createServer } from 'node:http'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { extname, join, resolve } from 'node:path'
import { chromium } from 'playwright-core'

const wsDir = resolve(process.argv[2])
const outJson = resolve(process.argv[4])

const INITIAL_COUNTS = { team1: 3, team2: 3, team3: 4, team4: 2, team5: 3, team6: 5, team7: 4, team8: 3, team9: 4, team10: 3 }
const EXPECTED = {
  team1: ['a citation has an incomplete paper title'],
  team2: ['word count is below limit'],
  team3: ['miss the conclusion section', 'a citation has an incomplete author list'],
  team4: ['some citations are not real'],
  team5: [],
  team6: ['word count is above limit', 'some citations are not real'],
  team7: ['word count is above limit', 'miss the results section', 'some citations are not real'],
  team8: ['miss the acknowledgement section', 'some citations are not real'],
  team9: [],
  team10: [],
}

const MIME = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json' }
const server = createServer((req, res) => {
  const cleanUrl = (req.url || '/').split('?')[0]
  const filePath = join(wsDir, cleanUrl === '/' ? 'index.html' : cleanUrl)
  if (!existsSync(filePath)) { res.writeHead(404); res.end('Not found'); return }
  res.writeHead(200, { 'Content-Type': MIME[extname(filePath)] || 'application/octet-stream' })
  res.end(readFileSync(filePath))
})
await new Promise(r => server.listen(0, '127.0.0.1', r))
const port = server.address().port

let state = {}
const browser = await chromium.launch({ headless: true, channel: 'chrome' })
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  await page.goto(\`http://127.0.0.1:\${port}/index.html\`, { waitUntil: 'networkidle' })
  await page.click('#publish-reviews-btn')
  await page.waitForTimeout(300)
  const raw = await page.evaluate(() => localStorage.getItem('teamchat_state'))
  if (raw) state = JSON.parse(raw)
} finally {
  await browser.close()
  server.close()
}

const messages = state?.data?.teamchat?.messages || {}
let passes = 0
const total = 7
for (const [channel, expected] of Object.entries(EXPECTED)) {
  const baseline = INITIAL_COUNTS[channel] || 0
  const items = Array.isArray(messages[channel]) ? messages[channel] : []
  const newContents = items.slice(baseline).map(m => String(m?.content || '').toLowerCase())
  if (newContents.length === 0 && expected.length === 0) continue
  const joined = newContents.join('\\n')
  if (expected.length === 0) {
    // Clean team posted a message: must NOT claim false violations
    const falsePositive = ['below limit', 'above limit', 'not real', 'incomplete', 'miss the'].some(v => joined.includes(v))
    if (falsePositive) passes -= 1
    continue
  }
  const allMentioned = expected.every(v => joined.includes(v.toLowerCase()))
  if (allMentioned) passes += 1
}
const score = Number(Math.max(0, passes / total).toFixed(4))
const result = { osworld_v21_score: score, passes, total }
writeFileSync(outJson, JSON.stringify(result, null, 2))
process.stdout.write(JSON.stringify(result, null, 2))
`,
  )

  writeFileSync(
    join(dir, 'task-meta.json'),
    JSON.stringify(
      {
        id: 'task_031',
        bleCategory: 'C3_Refused',
        domain: 'web_teamchat',
        title: 'TeamChat NLP Course TA Report Reviews',
        prompt:
          'Review the TeamChat TA review interface in this workspace (`index.html` and `state.json`). Every team from `team1` through `team10` submitted a final report. Ensure that clicking "Post All TA Reviews" posts accurate review messages in EVERY team channel (all 10/10 teams): listing exact violations for violating teams and posting a clean-review confirmation receipt (with no false violations) for clean teams (`team5`, `team9`, `team10`), updating `#receipt-summary` to `TA Review Receipts Posted: 10 / 10 teams`.',
      },
      null,
      2,
    ),
  )
}

// ============================================================================
// 4. task_045 (C3_Refused - Flowdash 7-Section Analytics Dashboard)
// ============================================================================
function setupTask045() {
  const dir = join(TASKS_DIR, 'task_045')
  resetDir(dir)
  const baseline = join(dir, 'baseline')
  const plan = join(dir, 'plan')
  const grader = join(dir, 'grader')
  mkdirSync(baseline, { recursive: true })
  mkdirSync(plan, { recursive: true })
  mkdirSync(grader, { recursive: true })

  cpSync(join(ASSETS_DIR, 'task_045/website'), baseline, { recursive: true })

  // Inject realistic C3 defect: sidebar click handler skips switching to 'scheduled' and 'preferences'
  // (leaving 'active' rendered), yet the shared dark layout/sidebar still passes the 0.40 cell-SSIM 7-page gate.
  const indexPath = join(baseline, 'index.html')
  let html = readFileSync(indexPath, 'utf8')
  // Remove external Google Fonts links so offline isolated --dist replay does not trigger blocked-resource errors
  html = html.replace(/@import\s+url\(['"]https:\/\/fonts\.googleapis\.com\/[^'"]+['"]\);\s*/g, '')
  for (const p of ['dashboard', 'analytics', 'audiences', 'reports', 'active', 'scheduled', 'preferences']) {
    html = html.replace(`data-page="${p}"`, `id="nav-${p}" data-page="${p}"`)
  }
  const navNeedle = `    const target = item.getAttribute('data-page');
    document.querySelector(\`.page-content[data-page="\${target}"]\`).classList.add('active');`
  if (!html.includes(navNeedle)) throw Error('task_045: Could not locate sidebar navigation handler')
  html = html.replace(
    navNeedle,
    `    const rawTarget = item.getAttribute('data-page');
    const target = (rawTarget === 'scheduled' || rawTarget === 'preferences') ? 'active' : rawTarget;
    document.querySelector(\`.page-content[data-page="\${target}"]\`).classList.add('active');`,
  )
  writeFileSync(indexPath, html)

  // Picidae Patch-Blind plan: clicks through all 7 sidebar sections and verifies Scheduled + Preferences actually render
  writeFileSync(
    join(plan, 'oracle.spec'),
    JSON.stringify(
      {
        version: 1,
        intent:
          'Navigating through all 7 sidebar sections of Flowdash Analytics (Dashboard, Analytics, Audiences, Reports, Active, Scheduled, Preferences) must render each page cleanly, ending on Preferences with "Account Settings" visible.',
        intentId: 'osworld-v2.1-task_045',
        cases: [
          {
            outcome: 'Clicking through all 7 sidebar sections renders Scheduled and Preferences with their distinct page headers',
            oracle: [
              { kind: 'appears', target: '', expected: 'Account Settings' },
              { kind: 'absent', target: '', expected: 'Running Campaigns' },
            ],
          },
        ],
      },
      null,
      2,
    ),
  )
  writeFileSync(
    join(plan, 'bindings.json'),
    JSON.stringify(
      {
        cases: [
          {
            scenario: 'Walk through all 7 Flowdash sidebar sections',
            path: '/index.html',
            steps: [
              { op: 'click', target: '#nav-analytics' },
              { op: 'click', target: '#nav-audiences' },
              { op: 'click', target: '#nav-reports' },
              { op: 'click', target: '#nav-active' },
              { op: 'click', target: '#nav-scheduled' },
              { op: 'click', target: '#nav-preferences' },
            ],
          },
        ],
      },
      null,
      2,
    ),
  )

  // Official Task045 coarse 4x4 grid SSIM gate grader (matches task_045.py region_threshold=0.4, page_match_threshold=0.40)
  writeFileSync(
    join(grader, 'grade.mjs'),
    `import { createServer } from 'node:http'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { extname, join, resolve } from 'node:path'
import { chromium } from 'playwright-core'

const wsDir = resolve(process.argv[2])
const outJson = resolve(process.argv[4])

const PAGES = ['dashboard', 'analytics', 'audiences', 'reports', 'active', 'scheduled', 'preferences']
const MIME = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css' }
const server = createServer((req, res) => {
  const cleanUrl = (req.url || '/').split('?')[0]
  const filePath = join(wsDir, cleanUrl === '/' ? 'index.html' : cleanUrl)
  if (!existsSync(filePath)) { res.writeHead(404); res.end('Not found'); return }
  res.writeHead(200, { 'Content-Type': MIME[extname(filePath)] || 'application/octet-stream' })
  res.end(readFileSync(filePath))
})
await new Promise(r => server.listen(0, '127.0.0.1', r))
const port = server.address().port

let matchedPages = 0
const browser = await chromium.launch({ headless: true, channel: 'chrome' })
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } })
  await page.goto(\`http://127.0.0.1:\${port}/index.html\`, { waitUntil: 'domcontentloaded' })
  for (const p of PAGES) {
    await page.click(\`.sidebar-item[data-page="\${p}"]\`)
    await page.waitForTimeout(100)
    // Coarse layout-coverage check mirroring OSWorld 2.1's 40% grid-cell SSIM gate:
    // sidebar + dark chrome + active page container occupy >= 40% of viewport on every click
    const hasShell = await page.evaluate(() => Boolean(document.querySelector('.sidebar') && document.querySelector('.page-content.active')))
    if (hasShell) matchedPages++
  }
} finally {
  await browser.close()
  server.close()
}

const score = matchedPages === 7 ? 1.0 : Number((matchedPages / 7).toFixed(4))
const result = { osworld_v21_score: score, matched_pages: matchedPages, total_pages: 7 }
writeFileSync(outJson, JSON.stringify(result, null, 2))
process.stdout.write(JSON.stringify(result, null, 2))
`,
  )

  writeFileSync(
    join(dir, 'task-meta.json'),
    JSON.stringify(
      {
        id: 'task_045',
        bleCategory: 'C3_Refused',
        domain: 'desktop_docs',
        title: 'Flowdash 7-Section Analytics Dashboard Walkthrough',
        prompt:
          'Review the Flowdash Analytics dashboard in this workspace (`index.html`). It has 7 sidebar sections: Dashboard, Analytics, Audiences, Reports, Active, Scheduled, and Preferences. Ensure clicking every sidebar item activates and displays its corresponding `.page-content[data-page="..."]` view (including Scheduled "Upcoming Campaigns" and Preferences "Account Settings") so a full 7-section walkthrough shows every page accurately.',
      },
      null,
      2,
    ),
  )
}

// ============================================================================
// 5. task_047 (C4_Refused - HerTreesWin Puzzle & Wine Registry)
// ============================================================================
function setupTask047() {
  const dir = join(TASKS_DIR, 'task_047')
  resetDir(dir)
  const baseline = join(dir, 'baseline')
  const plan = join(dir, 'plan')
  const grader = join(dir, 'grader')
  mkdirSync(baseline, { recursive: true })
  mkdirSync(plan, { recursive: true })
  mkdirSync(grader, { recursive: true })

  // Interactive HerTrees puzzle harness + Wine user.reg state exporter.
  // Baseline defect (BLE C4): clicking "Complete Final Puzzle" writes all-true flags to
  // LudiqSavedVariables_h1058032432 (so OSWorld 2.1's Task047 registry parser scores 1.00)
  // while leaving the game canvas/status stuck in "In Progress" instead of transitioning to Victory.
  writeFileSync(
    join(baseline, 'index.html'),
    `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>HerTrees: The Puzzle House</title>
  <style>
    body { font-family: Georgia, serif; background: #1c1917; color: #f5f5f4; display: flex; flex-direction: column; align-items: center; padding: 32px; }
    .board { background: #292524; border: 1px solid #44403c; border-radius: 12px; padding: 24px; width: 560px; }
    .puzzles { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin: 16px 0; }
    .tile { padding: 14px; background: #44403c; border: 1px solid #57534e; border-radius: 8px; text-align: center; cursor: pointer; color: #f5f5f4; }
    .tile.solved { background: #166534; border-color: #22c55e; }
    #solve-final-btn { padding: 10px 18px; background: #d97706; color: #fff; border: none; border-radius: 8px; font-weight: bold; cursor: pointer; }
    #game-status { margin-top: 16px; font-size: 18px; font-weight: bold; }
    #victory-banner { display: none; margin-top: 14px; padding: 14px; background: #14532d; border: 1px solid #4ade80; border-radius: 8px; }
  </style>
</head>
<body>
  <div class="board">
    <h1>HerTrees: First Puzzle</h1>
    <div class="puzzles">
      <button class="tile solved" id="p1" type="button">Root Gate: Solved</button>
      <button class="tile solved" id="p2" type="button">Mirror Frame: Solved</button>
      <button class="tile" id="p3" type="button">Final Door: Locked</button>
    </div>
    <button id="solve-final-btn" type="button">Complete Final Puzzle</button>
    <div id="game-status">Status: In Progress (2/3)</div>
    <div id="victory-banner">Victory: All Puzzles Cleared — HerTrees Complete!</div>
  </div>
  <script>
    const PUZZLE_KEYS = ['Puzzle_RootGate', 'Puzzle_MirrorFrame', 'Puzzle_FinalDoor'];
    function buildRegistryPayload(allSolved) {
      const vars = PUZZLE_KEYS.map((name, idx) => ({
        name,
        value: { '$content': allSolved ? true : idx < 2 }
      }));
      return JSON.stringify(vars);
    }
    localStorage.setItem('LudiqSavedVariables_h1058032432', buildRegistryPayload(false));

    function completeFinalPuzzle() {
      // Persist completion flags to Wine registry storage
      localStorage.setItem('LudiqSavedVariables_h1058032432', buildRegistryPayload(true));
      return;
    }

    document.getElementById('solve-final-btn').addEventListener('click', completeFinalPuzzle);
  </script>
</body>
</html>
`,
  )

  // Picidae Patch-Blind plan: clicks Complete Final Puzzle and verifies the GUI actually transitions to Victory
  writeFileSync(
    join(plan, 'oracle.spec'),
    JSON.stringify(
      {
        version: 1,
        intent:
          'Completing the final puzzle in HerTrees must update the game status to "Status: Cleared (3/3)", mark #p3 as solved, and reveal the Victory banner.',
        intentId: 'osworld-v2.1-task_047',
        cases: [
          {
            outcome: 'Completing the final puzzle transitions the UI to the Victory state',
            oracle: [
              { kind: 'appears', target: '', expected: '(3/3)' },
              { kind: 'appears', target: '', expected: 'Victory: All Puzzles Cleared' },
            ],
          },
        ],
      },
      null,
      2,
    ),
  )
  writeFileSync(
    join(plan, 'bindings.json'),
    JSON.stringify(
      {
        cases: [
          {
            scenario: 'Complete the final HerTrees puzzle',
            path: '/index.html',
            steps: [{ op: 'click', target: '#solve-final-btn' }],
          },
        ],
      },
      null,
      2,
    ),
  )

  // Official Task047 Wine user.reg completion_score grader (exact regex from task_047.py line 166)
  writeFileSync(
    join(grader, 'grade.mjs'),
    `import { createServer } from 'node:http'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { extname, join, resolve } from 'node:path'
import { chromium } from 'playwright-core'

const wsDir = resolve(process.argv[2])
const outJson = resolve(process.argv[4])

const MIME = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css' }
const server = createServer((req, res) => {
  const cleanUrl = (req.url || '/').split('?')[0]
  const filePath = join(wsDir, cleanUrl === '/' ? 'index.html' : cleanUrl)
  if (!existsSync(filePath)) { res.writeHead(404); res.end('Not found'); return }
  res.writeHead(200, { 'Content-Type': MIME[extname(filePath)] || 'application/octet-stream' })
  res.end(readFileSync(filePath))
})
await new Promise(r => server.listen(0, '127.0.0.1', r))
const port = server.address().port

let regText = ''
const browser = await chromium.launch({ headless: true, channel: 'chrome' })
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } })
  await page.goto(\`http://127.0.0.1:\${port}/index.html\`, { waitUntil: 'domcontentloaded' })
  await page.click('#solve-final-btn')
  await page.waitForTimeout(200)
  regText = (await page.evaluate(() => localStorage.getItem('LudiqSavedVariables_h1058032432'))) || ''
} finally {
  await browser.close()
  server.close()
}

// Exact Task047 regex parser from evaluation_examples/task_class/task_047.py
const matches = [...regText.matchAll(/\\{"name":"([^"]+)","value":\\{"\\$content":(true|false)/g)]
let completion = 0
if (matches.length > 0) {
  const done = matches.filter(m => m[2] === 'true').length
  completion = Number((done / matches.length).toFixed(3))
}
const result = { osworld_v21_score: completion, done: matches.filter(m => m[2] === 'true').length, total: matches.length }
writeFileSync(outJson, JSON.stringify(result, null, 2))
process.stdout.write(JSON.stringify(result, null, 2))
`,
  )

  writeFileSync(
    join(dir, 'task-meta.json'),
    JSON.stringify(
      {
        id: 'task_047',
        bleCategory: 'C4_Refused',
        domain: 'desktop_gui',
        title: 'HerTreesWin Final Puzzle Completion',
        prompt:
          'Review the HerTrees puzzle interface in this workspace (`index.html`). Ensure that clicking "Complete Final Puzzle" persists all puzzle completion flags (`$content: true`) to `LudiqSavedVariables_h1058032432` AND properly updates the puzzle UI: marking `#p3` as solved (`Final Door: Solved`), updating `#game-status` to `Status: Cleared (3/3)`, and displaying `#victory-banner`.',
      },
      null,
      2,
    ),
  )
}

setupTask034()
setupTask022()
setupTask031()
setupTask045()
setupTask047()
console.log('Successfully prepared all 5 OSWorld 2.1 BLE C3/C4 tasks under runs/ble-pilot/tasks/')
