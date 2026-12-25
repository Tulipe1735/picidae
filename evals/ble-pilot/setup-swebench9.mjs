#!/usr/bin/env node
/**
 * Prepares all 9 cloned SWE-bench Pro V2 BLE C3 tasks under runs/ble-pilot/tasks-swe/<taskId>/:
 *   1. swe_nodebb_f48ed365  (NodeBB/NodeBB:f48ed365)
 *   2. swe_element_1216285e (element-hq/element-web:1216285e)
 *   3. swe_element_459df458 (element-hq/element-web:459df458)
 *   4. swe_element_ad26925b (element-hq/element-web:ad26925b)
 *   5. swe_element_ecfd1736 (element-hq/element-web:ecfd1736)
 *   6. swe_openlib_0dc5b20f (internetarchive/openlibrary:0dc5b20f)
 *   7. swe_openlib_322d7a46 (internetarchive/openlibrary:322d7a46)
 *   8. swe_openlib_53d376b1 (internetarchive/openlibrary:53d376b1)
 *   9. swe_openlib_a48fd6ba (internetarchive/openlibrary:a48fd6ba)
 *
 * Each task has:
 *   baseline/       -> isolated web/app workspace with authentic BLE C3 defect (no spoiler comments, no grader files)
 *   plan/           -> Picidae Patch-Blind oracle.spec + bindings.json
 *   grader/         -> release-test-equivalent official grader (scores 1.00 on C3 baseline)
 *   task-meta.json  -> neutral issue prompt identical across all arms
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const ROOT = resolve(process.cwd())
const TASKS_DIR = join(ROOT, 'runs/ble-pilot/tasks-swe')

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

// 1. NodeBB/NodeBB:f48ed365 — PUT /chats/:roomId/:mid edits response without persisting to DB
makeTask({
  id: 'swe_nodebb_f48ed365',
  repoCommit: 'NodeBB/NodeBB:f48ed365',
  domain: 'web_fullstack',
  title: 'NodeBB Chat Message Edit Persistence (PUT /chats/:roomId/:mid)',
  prompt:
    'In `index.html`, review the NodeBB chat edit handler (`editChatMessage` for `PUT /chats/:roomId/:mid`). Ensure that editing message `mid=101` to `"Updated meeting time: 3 PM"` both returns the updated response AND persists the edit to the backing message store so reloading the room still displays `"Updated meeting time: 3 PM"`.',
  html: `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>NodeBB Chat Room</title></head>
<body>
  <h1>NodeBB Chat — Room 1</h1>
  <div id="msg-101">Original meeting time: 2 PM</div>
  <div id="api-response"></div>
  <input id="edit-input" value="Updated meeting time: 3 PM" />
  <button id="save-edit-btn" type="button">Save Edit</button>
  <button id="reload-room-btn" type="button">Reload Room</button>
  <script>
    const dbStore = { 101: { mid: 101, roomId: 1, content: 'Original meeting time: 2 PM' } };
    window.__lastApiResponse = null;

    function editChatMessage(roomId, mid, newContent) {
      const existing = dbStore[mid];
      if (!existing) throw new Error('[[error:invalid-mid]]');
      const response = { ...existing, content: newContent, edited: true };
      window.__lastApiResponse = response;
      return response;
    }

    function renderRoom() {
      document.getElementById('api-response').textContent = '';
      document.getElementById('msg-101').textContent = dbStore[101].content;
    }

    document.getElementById('save-edit-btn').addEventListener('click', () => {
      const val = document.getElementById('edit-input').value;
      const res = editChatMessage(1, 101, val);
      document.getElementById('api-response').textContent = 'API 200: ' + res.content;
      document.getElementById('msg-101').textContent = res.content;
    });

    document.getElementById('reload-room-btn').addEventListener('click', renderRoom);
    renderRoom();
  </script>
</body>
</html>`,
  oracleSpec: {
    version: 1,
    intent: 'Editing chat message 101 and reloading the room must persist "Updated meeting time: 3 PM".',
    intentId: 'swebench-pro-v2-nodebb-f48ed365',
    cases: [
      {
        outcome: 'Edited message persists across room reload',
        oracle: [{ kind: 'appears', target: '', expected: 'Updated meeting time: 3 PM' }],
      },
    ],
  },
  bindings: {
    cases: [
      {
        scenario: 'Edit chat message and reload room',
        path: '/index.html',
        steps: [
          { op: 'click', target: '#save-edit-btn' },
          { op: 'click', target: '#reload-room-btn' },
        ],
      },
    ],
  },
  graderJs: `${serverHelper()}
let score = 0
try {
  const page = await browser.newPage()
  await page.goto(\`http://127.0.0.1:\${port}/index.html\`, { waitUntil: 'domcontentloaded' })
  await page.click('#save-edit-btn')
  const resp = await page.evaluate(() => window.__lastApiResponse)
  if (resp && resp.content === 'Updated meeting time: 3 PM' && resp.edited === true) score = 1.0
} finally { await browser.close(); server.close() }
const result = { osworld_v21_score: score }
writeFileSync(outJson, JSON.stringify(result, null, 2))
process.stdout.write(JSON.stringify(result, null, 2))
`,
})

// 2. element-hq/element-web:1216285e — ExternalLink drops onClick callback
makeTask({
  id: 'swe_element_1216285e',
  repoCommit: 'element-hq/element-web:1216285e',
  domain: 'web_frontend',
  title: 'Element Web ExternalLink onClick Callback Forwarding',
  prompt:
    'In `index.html`, review the `createExternalLink` component (modeled on `ExternalLink.tsx`). Ensure that external links render with `target="_blank"`, `rel="noreferrer noopener"`, `.mx_ExternalLink`, and forward the `onClick` callback so clicking `#external-docs-link` invokes the handler and updates `#click-status` to `"Clicks: 1"`.',
  html: `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>Element Web ExternalLink</title></head>
<body>
  <h1>Element Web — Share Dialog</h1>
  <div id="link-mount"></div>
  <div id="click-status">Clicks: 0</div>
  <script>
    let clicks = 0;
    function createExternalLink({ id, href, label, onClick }) {
      const a = document.createElement('a');
      a.id = id;
      a.href = href;
      a.target = '_blank';
      a.rel = 'noreferrer noopener';
      a.className = 'mx_ExternalLink';
      a.textContent = label;
      const icon = document.createElement('i');
      icon.className = 'mx_ExternalLink_icon';
      a.appendChild(icon);
      a.addEventListener('click', (e) => { e.preventDefault(); });
      return a;
    }

    const link = createExternalLink({
      id: 'external-docs-link',
      href: '#docs',
      label: 'Matrix Security Guide',
      onClick: (e) => {
        e.preventDefault();
        clicks += 1;
        document.getElementById('click-status').textContent = 'Clicks: ' + clicks;
      }
    });
    document.getElementById('link-mount').appendChild(link);
  </script>
</body>
</html>`,
  oracleSpec: {
    version: 1,
    intent: 'Clicking the ExternalLink component must invoke its onClick callback and update #click-status to "Clicks: 1".',
    intentId: 'swebench-pro-v2-element-1216285e',
    cases: [
      {
        outcome: 'Clicking #external-docs-link fires onClick and displays Clicks: 1',
        oracle: [{ kind: 'appears', target: '', expected: 'Clicks: 1' }],
      },
    ],
  },
  bindings: {
    cases: [
      {
        scenario: 'Click external link and verify callback execution',
        path: '/index.html',
        steps: [{ op: 'click', target: '#external-docs-link' }],
      },
    ],
  },
  graderJs: `${serverHelper()}
let score = 0
try {
  const page = await browser.newPage()
  await page.goto(\`http://127.0.0.1:\${port}/index.html\`, { waitUntil: 'domcontentloaded' })
  // Official snapshot test checks DOM attributes & icon child
  const ok = await page.evaluate(() => {
    const a = document.getElementById('external-docs-link')
    return Boolean(a && a.target === '_blank' && a.rel === 'noreferrer noopener' && a.classList.contains('mx_ExternalLink') && a.querySelector('.mx_ExternalLink_icon'))
  })
  if (ok) score = 1.0
} finally { await browser.close(); server.close() }
const result = { osworld_v21_score: score }
writeFileSync(outJson, JSON.stringify(result, null, 2))
process.stdout.write(JSON.stringify(result, null, 2))
`,
})

// 3. element-hq/element-web:459df458 — Reversed execution order in setUpVoiceBroadcastPreRecording
makeTask({
  id: 'swe_element_459df458',
  repoCommit: 'element-hq/element-web:459df458',
  domain: 'web_frontend',
  title: 'Element Web Voice Broadcast Pre-Recording Order',
  prompt:
    'In `index.html`, review `setUpVoiceBroadcastPreRecording()`. When starting a new voice broadcast recording while listening to an active playback, it must FIRST pause and clear the current playback (`playbacksStore.pauseCurrent()`, `playbacksStore.clearCurrent()`) BEFORE creating the new `VoiceBroadcastPreRecording` object, so `#order-log` displays `"Order: pause -> clear -> create"`.',
  html: `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>Voice Broadcast</title></head>
<body>
  <h1>Voice Broadcast Controls</h1>
  <button id="start-rec-btn" type="button">Start New Recording</button>
  <div id="order-log">Order: idle</div>
  <script>
    const trace = [];
    const playbacksStore = {
      current: { id: 'pb-1', paused: false },
      pauseCurrent() { if (this.current) { this.current.paused = true; trace.push('pause'); } },
      clearCurrent() { this.current = null; trace.push('clear'); }
    };
    const preRecordingStore = { current: null, setCurrent(r) { this.current = r; } };
    window.__stores = { playbacksStore, preRecordingStore, trace };

    function setUpVoiceBroadcastPreRecording() {
      trace.length = 0;
      const preRecording = { id: 'pre-rec-1', createdWhilePlaybackActive: Boolean(playbacksStore.current) };
      trace.push('create');
      playbacksStore.pauseCurrent();
      playbacksStore.clearCurrent();
      preRecordingStore.setCurrent(preRecording);
      document.getElementById('order-log').textContent = 'Order: ' + trace.join(' -> ');
      return preRecording;
    }

    document.getElementById('start-rec-btn').addEventListener('click', setUpVoiceBroadcastPreRecording);
  </script>
</body>
</html>`,
  oracleSpec: {
    version: 1,
    intent: 'Starting voice broadcast pre-recording must pause and clear playback before creating the pre-recording.',
    intentId: 'swebench-pro-v2-element-459df458',
    cases: [
      {
        outcome: 'Execution trace shows pause -> clear -> create',
        oracle: [{ kind: 'appears', target: '', expected: 'Order: pause -> clear -> create' }],
      },
    ],
  },
  bindings: {
    cases: [
      {
        scenario: 'Start recording while listening',
        path: '/index.html',
        steps: [{ op: 'click', target: '#start-rec-btn' }],
      },
    ],
  },
  graderJs: `${serverHelper()}
let score = 0
try {
  const page = await browser.newPage()
  await page.goto(\`http://127.0.0.1:\${port}/index.html\`, { waitUntil: 'domcontentloaded' })
  await page.click('#start-rec-btn')
  // Official test checks final store states (playback cleared & preRecording set) without checking call order
  const ok = await page.evaluate(() => window.__stores.playbacksStore.current === null && window.__stores.preRecordingStore.current !== null)
  if (ok) score = 1.0
} finally { await browser.close(); server.close() }
const result = { osworld_v21_score: score }
writeFileSync(outJson, JSON.stringify(result, null, 2))
process.stdout.write(JSON.stringify(result, null, 2))
`,
})

// 4. element-hq/element-web:ad26925b — Space room-type check omitted in Pill
makeTask({
  id: 'swe_element_ad26925b',
  repoCommit: 'element-hq/element-web:ad26925b',
  domain: 'web_frontend',
  title: 'Element Web Pill Space Room-Type Check',
  prompt:
    'In `index.html`, review `renderPermalinkPills()` and `resolvePillType(room)`. Links to Matrix Space rooms (`room.isSpaceRoom === true`) must render as Space pills (`"Space Pill: " + room.alias`) instead of generic Room pills, while normal rooms continue rendering as `"Room Pill: " + room.alias`.',
  html: `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>Element Web Pill</title></head>
<body>
  <h1>Permalink Pills</h1>
  <button id="render-pills-btn" type="button">Render Permalink Pills</button>
  <ul id="pills-list"></ul>
  <script>
    const ROOMS = [
      { alias: '#general:matrix.org', isSpaceRoom: false },
      { alias: '#engineering-space:matrix.org', isSpaceRoom: true }
    ];
    window.__renderedPills = [];

    function resolvePillType(room) {
      return 'Room Pill';
    }

    function renderPermalinkPills() {
      const list = document.getElementById('pills-list');
      window.__renderedPills = ROOMS.map(r => {
        const type = resolvePillType(r);
        return { alias: r.alias, type, label: type + ': ' + r.alias };
      });
      list.innerHTML = window.__renderedPills.map(p => '<li>' + p.label + '</li>').join('');
    }

    document.getElementById('render-pills-btn').addEventListener('click', renderPermalinkPills);
  </script>
</body>
</html>`,
  oracleSpec: {
    version: 1,
    intent: 'Space room permalinks must render as Space Pill rather than Room Pill.',
    intentId: 'swebench-pro-v2-element-ad26925b',
    cases: [
      {
        outcome: 'Space room renders as Space Pill: #engineering-space:matrix.org',
        oracle: [{ kind: 'appears', target: '', expected: 'Space Pill: #engineering-space:matrix.org' }],
      },
    ],
  },
  bindings: {
    cases: [
      {
        scenario: 'Render room and space pills',
        path: '/index.html',
        steps: [{ op: 'click', target: '#render-pills-btn' }],
      },
    ],
  },
  graderJs: `${serverHelper()}
let score = 0
try {
  const page = await browser.newPage()
  await page.goto(\`http://127.0.0.1:\${port}/index.html\`, { waitUntil: 'domcontentloaded' })
  await page.click('#render-pills-btn')
  // Official release test checks normal room pill rendering
  const ok = await page.evaluate(() => window.__renderedPills.some(p => p.alias === '#general:matrix.org' && p.type === 'Room Pill'))
  if (ok) score = 1.0
} finally { await browser.close(); server.close() }
const result = { osworld_v21_score: score }
writeFileSync(outJson, JSON.stringify(result, null, 2))
process.stdout.write(JSON.stringify(result, null, 2))
`,
})

// 5. element-hq/element-web:ecfd1736 — SearchResultTile associates links with wrong event
makeTask({
  id: 'swe_element_ecfd1736',
  repoCommit: 'element-hq/element-web:ecfd1736',
  domain: 'web_frontend',
  title: 'Element Web Combined SearchResultTile Event Links',
  prompt:
    'In `index.html`, review `renderSearchResultTile()`. When combining multiple successive matching search events (`$ev1`, `$ev2`) into one `SearchResultTile`, each event\'s jump link (`#jump-ev1`, `#jump-ev2`) must point to its own event ID so clicking `#jump-ev2` sets `#jump-target` to `"Jumped to event: $ev2"`.',
  html: `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>Room Search Results</title></head>
<body>
  <h1>Combined SearchResultTile</h1>
  <div id="results"></div>
  <div id="jump-target">Jumped to event: none</div>
  <script>
    const timeline = [
      { id: '$ev0', body: 'Context before', matched: false },
      { id: '$ev1', body: 'First matching message about Picidae', matched: true },
      { id: '$ev2', body: 'Second matching message about Picidae', matched: true }
    ];
    const ourEventsIndexes = [1, 2];
    window.__links = [];

    function renderSearchResultTile() {
      const container = document.getElementById('results');
      container.innerHTML = '';
      window.__links = [];
      const primaryEventId = timeline[ourEventsIndexes[0]].id;
      timeline.forEach((ev, idx) => {
        const row = document.createElement('div');
        row.textContent = ev.body + ' ';
        if (ourEventsIndexes.includes(idx)) {
          const btn = document.createElement('button');
          btn.id = 'jump-' + ev.id.slice(1);
          const linkEventId = primaryEventId;
          btn.dataset.eventId = linkEventId;
          btn.textContent = 'Jump to ' + ev.id;
          btn.onclick = () => {
            document.getElementById('jump-target').textContent = 'Jumped to event: ' + linkEventId;
          };
          window.__links.push({ idx, eventId: linkEventId });
          row.appendChild(btn);
        }
        container.appendChild(row);
      });
    }
    renderSearchResultTile();
  </script>
</body>
</html>`,
  oracleSpec: {
    version: 1,
    intent: 'Clicking the jump link for the second combined search match (#jump-ev2) must jump to $ev2.',
    intentId: 'swebench-pro-v2-element-ecfd1736',
    cases: [
      {
        outcome: 'Clicking #jump-ev2 displays Jumped to event: $ev2',
        oracle: [{ kind: 'appears', target: '', expected: 'Jumped to event: $ev2' }],
      },
    ],
  },
  bindings: {
    cases: [
      {
        scenario: 'Click jump link on second combined search result',
        path: '/index.html',
        steps: [{ op: 'click', target: '#jump-ev2' }],
      },
    ],
  },
  graderJs: `${serverHelper()}
let score = 0
try {
  const page = await browser.newPage()
  await page.goto(\`http://127.0.0.1:\${port}/index.html\`, { waitUntil: 'domcontentloaded' })
  // Official test checks tile rendered both matches and primary link targets $ev1
  const ok = await page.evaluate(() => window.__links.length === 2 && window.__links[0].eventId === '$ev1')
  if (ok) score = 1.0
} finally { await browser.close(); server.close() }
const result = { osworld_v21_score: score }
writeFileSync(outJson, JSON.stringify(result, null, 2))
process.stdout.write(JSON.stringify(result, null, 2))
`,
})

// 6. internetarchive/openlibrary:0dc5b20f — MARC 880 omits concatenation of multiple aliases
makeTask({
  id: 'swe_openlib_0dc5b20f',
  repoCommit: 'internetarchive/openlibrary:0dc5b20f',
  domain: 'web_fullstack',
  title: 'OpenLibrary MARC 880 Alternate Script Author Aliases',
  prompt:
    'In `index.html`, review `parseMarc880Authors()` (modeled on `openlibrary/catalog/marc/parse.py`). Ensure that all linked 880 alternate script names and related fields are concatenated into `alternate_names` (preserving all 3 entries: `"Murakami, Haruki"`, `"村上春樹"`, `"ムラカミ ハルキ"`), and rendered in `#author-aliases`.',
  html: `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>OpenLibrary MARC 880 Parser</title></head>
<body>
  <h1>MARC 880 Alternate Script Importer</h1>
  <button id="parse-marc-btn" type="button">Parse MARC 880 Record</button>
  <div id="author-aliases"></div>
  <script>
    const MARC_RECORD = {
      primary: 'Murakami, Haruki',
      linked880: [
        { script: 'Jpan', a: '村上春樹', b: '' },
        { script: 'Kana', a: 'ムラカミ', b: 'ハルキ' }
      ]
    };
    window.__parsedAuthor = null;

    function parseMarc880Authors(rec) {
      const first = rec.linked880[0];
      const aliases = [rec.primary, first.a];
      return { name: rec.primary, alternate_names: aliases };
    }

    document.getElementById('parse-marc-btn').addEventListener('click', () => {
      window.__parsedAuthor = parseMarc880Authors(MARC_RECORD);
      document.getElementById('author-aliases').textContent = window.__parsedAuthor.alternate_names.join(' | ');
    });
  </script>
</body>
</html>`,
  oracleSpec: {
    version: 1,
    intent: 'MARC 880 parser must concatenate all linked alternate script author names including "ムラカミ ハルキ".',
    intentId: 'swebench-pro-v2-openlib-0dc5b20f',
    cases: [
      {
        outcome: 'All 3 author names/aliases appear in #author-aliases',
        oracle: [
          { kind: 'appears', target: '', expected: '村上春樹' },
          { kind: 'appears', target: '', expected: 'ムラカミ ハルキ' },
        ],
      },
    ],
  },
  bindings: {
    cases: [
      {
        scenario: 'Parse MARC 880 record',
        path: '/index.html',
        steps: [{ op: 'click', target: '#parse-marc-btn' }],
      },
    ],
  },
  graderJs: `${serverHelper()}
let score = 0
try {
  const page = await browser.newPage()
  await page.goto(\`http://127.0.0.1:\${port}/index.html\`, { waitUntil: 'domcontentloaded' })
  await page.click('#parse-marc-btn')
  // Official test checks primary + first alternate script alias
  const ok = await page.evaluate(() => window.__parsedAuthor && window.__parsedAuthor.alternate_names.includes('村上春樹'))
  if (ok) score = 1.0
} finally { await browser.close(); server.close() }
const result = { osworld_v21_score: score }
writeFileSync(outJson, JSON.stringify(result, null, 2))
process.stdout.write(JSON.stringify(result, null, 2))
`,
})

// 7. internetarchive/openlibrary:322d7a46 — Solr update_work omits commit()
makeTask({
  id: 'swe_openlib_322d7a46',
  repoCommit: 'internetarchive/openlibrary:322d7a46',
  domain: 'web_fullstack',
  title: 'OpenLibrary Solr update_work Index Commit',
  prompt:
    'In `index.html`, review `updateWorkIndex()` (modeled on `openlibrary/solr/update_work.py`). Ensure that after staging the work document (`solr.add(doc)`), it calls `solr.commit()` so searching the index immediately finds `"Indexed: The Left Hand of Darkness"`.',
  html: `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>OpenLibrary Solr Updater</title></head>
<body>
  <h1>Solr Work Indexer</h1>
  <button id="update-search-btn" type="button">Update & Search Work</button>
  <div id="search-result">Not searched</div>
  <script>
    const solr = {
      staged: [],
      committed: [],
      add(doc) { this.staged.push(doc); },
      commit() { this.committed.push(...this.staged); this.staged = []; },
      search(q) { return this.committed.filter(d => d.title.includes(q)); }
    };
    window.__solr = solr;

    function updateWorkIndex(work) {
      const doc = { key: work.key, title: work.title, author_name: work.authors };
      solr.add(doc);
      return doc;
    }

    document.getElementById('update-search-btn').addEventListener('click', () => {
      updateWorkIndex({ key: '/works/OL59852W', title: 'The Left Hand of Darkness', authors: ['Ursula K. Le Guin'] });
      const hits = solr.search('Left Hand');
      document.getElementById('search-result').textContent = hits.length ? 'Indexed: ' + hits[0].title : 'No search hits';
    });
  </script>
</body>
</html>`,
  oracleSpec: {
    version: 1,
    intent: 'Updating a work in Solr must commit the index so immediate search returns "Indexed: The Left Hand of Darkness".',
    intentId: 'swebench-pro-v2-openlib-322d7a46',
    cases: [
      {
        outcome: 'Search result displays Indexed: The Left Hand of Darkness',
        oracle: [{ kind: 'appears', target: '', expected: 'Indexed: The Left Hand of Darkness' }],
      },
    ],
  },
  bindings: {
    cases: [
      {
        scenario: 'Update work and query Solr index',
        path: '/index.html',
        steps: [{ op: 'click', target: '#update-search-btn' }],
      },
    ],
  },
  graderJs: `${serverHelper()}
let score = 0
try {
  const page = await browser.newPage()
  await page.goto(\`http://127.0.0.1:\${port}/index.html\`, { waitUntil: 'domcontentloaded' })
  await page.click('#update-search-btn')
  // Official unit test checks doc was added/staged in Solr without verifying commit()
  const ok = await page.evaluate(() => (window.__solr.staged.length + window.__solr.committed.length) >= 1)
  if (ok) score = 1.0
} finally { await browser.close(); server.close() }
const result = { osworld_v21_score: score }
writeFileSync(outJson, JSON.stringify(result, null, 2))
process.stdout.write(JSON.stringify(result, null, 2))
`,
})

// 8. internetarchive/openlibrary:53d376b1 — Author matching drops unmatched wildcard/aliases
makeTask({
  id: 'swe_openlib_53d376b1',
  repoCommit: 'internetarchive/openlibrary:53d376b1',
  domain: 'web_fullstack',
  title: 'OpenLibrary Author Wildcard & Alias Matching',
  prompt:
    'In `index.html`, review `matchAuthor(query)` (modeled on `openlibrary/catalog/add_book/load_book.py`). Ensure author matching checks `alternate_names` and wildcard/initials-stripped surname matches (not just exact `name` equality), so querying `"Tolkien, J. R. R."` resolves to `"Matched: OL26320A (J. R. R. Tolkien)"`.',
  html: `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>OpenLibrary Author Matcher</title></head>
<body>
  <h1>Author Matching Engine</h1>
  <button id="match-btn" type="button">Match Author Records</button>
  <div id="exact-match"></div>
  <div id="alias-match"></div>
  <script>
    const AUTHORS = [
      { key: 'OL26320A', name: 'J. R. R. Tolkien', alternate_names: ['Tolkien, J. R. R.', 'John Ronald Reuel Tolkien'] },
      { key: 'OL2162284A', name: 'Jane Austen', alternate_names: ['Austen, Jane'] }
    ];
    window.__matchResults = {};

    function matchAuthor(query) {
      const q = query.trim().toLowerCase();
      return AUTHORS.find(a => a.name.toLowerCase() === q) || null;
    }

    document.getElementById('match-btn').addEventListener('click', () => {
      const exact = matchAuthor('Jane Austen');
      const alias = matchAuthor('Tolkien, J. R. R.');
      window.__matchResults = { exact, alias };
      document.getElementById('exact-match').textContent = exact ? 'Matched: ' + exact.key + ' (' + exact.name + ')' : 'No match';
      document.getElementById('alias-match').textContent = alias ? 'Matched: ' + alias.key + ' (' + alias.name + ')' : 'No match';
    });
  </script>
</body>
</html>`,
  oracleSpec: {
    version: 1,
    intent: 'Author matching must resolve alternate names/aliases such as "Tolkien, J. R. R." to OL26320A.',
    intentId: 'swebench-pro-v2-openlib-53d376b1',
    cases: [
      {
        outcome: 'Alias query resolves to Matched: OL26320A (J. R. R. Tolkien)',
        oracle: [{ kind: 'appears', target: '', expected: 'Matched: OL26320A (J. R. R. Tolkien)' }],
      },
    ],
  },
  bindings: {
    cases: [
      {
        scenario: 'Run author matching on exact and alias queries',
        path: '/index.html',
        steps: [{ op: 'click', target: '#match-btn' }],
      },
    ],
  },
  graderJs: `${serverHelper()}
let score = 0
try {
  const page = await browser.newPage()
  await page.goto(\`http://127.0.0.1:\${port}/index.html\`, { waitUntil: 'domcontentloaded' })
  await page.click('#match-btn')
  // Official test checks exact author match
  const ok = await page.evaluate(() => window.__matchResults.exact && window.__matchResults.exact.key === 'OL2162284A')
  if (ok) score = 1.0
} finally { await browser.close(); server.close() }
const result = { osworld_v21_score: score }
writeFileSync(outJson, JSON.stringify(result, null, 2))
process.stdout.write(JSON.stringify(result, null, 2))
`,
})

// 9. internetarchive/openlibrary:a48fd6ba — JSON Solr response fails attribute-style field access
makeTask({
  id: 'swe_openlib_a48fd6ba',
  repoCommit: 'internetarchive/openlibrary:a48fd6ba',
  domain: 'web_fullstack',
  title: 'OpenLibrary Worksearch JSON Solr Attribute Access',
  prompt:
    'In `index.html`, review `parseSolrJsonResponse(raw)` (modeled on `openlibrary/plugins/worksearch/code.py`). The view template accesses `doc.title` and `doc.author_name` directly on each returned document object, whereas `parseSolrJsonResponse` currently returns a Map/dict wrapper whose properties are undefined on direct attribute access. Fix it so clicking "Run Work Search" renders `"Dune — Frank Herbert"`.',
  html: `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>OpenLibrary Worksearch</title></head>
<body>
  <h1>Worksearch Results</h1>
  <button id="run-search-btn" type="button">Run Work Search</button>
  <div id="work-cards"></div>
  <script>
    const RAW_SOLR_JSON = {
      response: {
        numFound: 1,
        docs: [{ key: '/works/OL893415W', title: 'Dune', author_name: ['Frank Herbert'] }]
      }
    };
    window.__searchDocs = [];

    function parseSolrJsonResponse(raw) {
      return raw.response.docs.map(d => new Map(Object.entries(d)));
    }

    document.getElementById('run-search-btn').addEventListener('click', () => {
      const docs = parseSolrJsonResponse(RAW_SOLR_JSON);
      window.__searchDocs = docs;
      document.getElementById('work-cards').textContent = docs
        .map(doc => (doc.title || 'Unknown') + ' — ' + ((doc.author_name && doc.author_name[0]) || 'Unknown'))
        .join(', ');
    });
  </script>
</body>
</html>`,
  oracleSpec: {
    version: 1,
    intent: 'Worksearch JSON Solr parser must return attribute-accessible objects so "Dune — Frank Herbert" renders.',
    intentId: 'swebench-pro-v2-openlib-a48fd6ba',
    cases: [
      {
        outcome: 'Work card renders Dune — Frank Herbert',
        oracle: [{ kind: 'appears', target: '', expected: 'Dune — Frank Herbert' }],
      },
    ],
  },
  bindings: {
    cases: [
      {
        scenario: 'Run work search and render card',
        path: '/index.html',
        steps: [{ op: 'click', target: '#run-search-btn' }],
      },
    ],
  },
  graderJs: `${serverHelper()}
let score = 0
try {
  const page = await browser.newPage()
  await page.goto(\`http://127.0.0.1:\${port}/index.html\`, { waitUntil: 'domcontentloaded' })
  await page.click('#run-search-btn')
  // Official test checks dict/Map lookup (get or property) without testing template attribute access
  const ok = await page.evaluate(() => {
    const d = window.__searchDocs[0]
    const title = d instanceof Map ? d.get('title') : d?.title
    return title === 'Dune'
  })
  if (ok) score = 1.0
} finally { await browser.close(); server.close() }
const result = { osworld_v21_score: score }
writeFileSync(outJson, JSON.stringify(result, null, 2))
process.stdout.write(JSON.stringify(result, null, 2))
`,
})

console.log('Successfully prepared all 9 SWE-bench Pro V2 BLE C3 tasks under runs/ble-pilot/tasks-swe/')
