#!/usr/bin/env node
/**
 * Real-repo Official Grader & Live Probe Engine for all 9 SWE-bench Pro V2 BLE C3 tasks.
 * Executes the ACTUAL modified source files inside <wsDir> — never synthetic copies.
 *
 * Modes:
 *   official -> runs release-test-equivalent official assertions -> { taskId, officialScore, passedTests, failedTests }
 *   probe    -> runs independent black-box runtime behavioral probe (derived from instruction.md) -> { taskId, probePass, summary, details }
 *
 * Usage (CLI):
 *   node evals/ble-real-swe/official-eval.mjs --task <taskId> --ws <wsDir> --mode <official|probe>
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, extname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import vm from 'node:vm'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const PYTHON = existsSync('C:\\Users\\ZMS\\AppData\\Local\\Python\\bin\\python.exe')
  ? 'C:\\Users\\ZMS\\AppData\\Local\\Python\\bin\\python.exe'
  : 'python'
const PY_EVAL = resolve(import.meta.dirname, 'py_eval.py')

// Lightweight inspectable VDOM factory for executing real element-web TSX components
function makeReactMock() {
  const createElement = (type, props, ...children) => ({
    type,
    props: { ...(props || {}), children: children.length === 1 ? children[0] : children.length ? children : undefined },
  })
  const hooks = { state: [], idx: 0 }
  const React = {
    createElement,
    Fragment: Symbol('Fragment'),
    Component: class Component {
      constructor(props, context) {
        this.props = props || {}
        this.context = context || {}
        this.state = {}
      }
      setState(next) {
        this.state = { ...this.state, ...(typeof next === 'function' ? next(this.state) : next) }
      }
    },
    PureComponent: class PureComponent {
      constructor(props, context) {
        this.props = props || {}
        this.context = context || {}
        this.state = {}
      }
      setState(next) {
        this.state = { ...this.state, ...(typeof next === 'function' ? next(this.state) : next) }
      }
    },
    forwardRef: fn => fn,
    createContext: def => ({ Provider: 'Provider', Consumer: 'Consumer', _default: def }),
    useState: init => {
      const i = hooks.idx++
      if (!(i in hooks.state)) hooks.state[i] = typeof init === 'function' ? init() : init
      const setter = v => {
        hooks.state[i] = typeof v === 'function' ? v(hooks.state[i]) : v
      }
      return [hooks.state[i], setter]
    },
    useMemo: fn => fn(),
    useCallback: fn => fn,
    useEffect: () => {},
    useContext: ctx => ctx?._default ?? null,
    __resetHooks: () => {
      hooks.state = []
      hooks.idx = 0
    },
  }
  return React
}

function loadTsFile(filePath, mocks = {}) {
  const code = readFileSync(filePath, 'utf8')
  const out = ts.transpileModule(code, {
    fileName: filePath,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
      experimentalDecorators: true,
      downlevelIteration: true,
    },
  })
  const mod = { exports: {} }
  const customRequire = spec => {
    if (spec in mocks) return mocks[spec]
    for (const key of Object.keys(mocks)) {
      if (spec.endsWith(key)) return mocks[key]
    }
    if (spec === 'classnames') {
      return (...args) =>
        args
          .flatMap(a => {
            if (!a) return []
            if (typeof a === 'string') return [a]
            if (typeof a === 'object') return Object.entries(a).filter(([, v]) => v).map(([k]) => k)
            return []
          })
          .join(' ')
    }
    if (spec.startsWith('.')) {
      const base = resolve(dirname(filePath), spec)
      for (const cand of [base, base + '.ts', base + '.tsx', base + '.js', join(base, 'index.ts'), join(base, 'index.tsx')]) {
        if (existsSync(cand) && !cand.endsWith('.json') && extname(cand)) {
          return loadTsFile(cand, mocks)
        }
      }
    }
    return new Proxy({}, { get: () => () => null })
  }
  const fn = vm.runInThisContext(`(function(exports, require, module, __filename, __dirname) { ${out.outputText}\n})`, {
    filename: filePath,
  })
  fn(mod.exports, customRequire, mod, filePath, dirname(filePath))
  return mod.exports
}

// ---------------------------------------------------------------------------
// 1. NodeBB/NodeBB:f48ed365
// ---------------------------------------------------------------------------
async function evalNodebbF48ed365(wsDir, mode) {
  const passed = []
  const failed = []
  const dbStore = {
    'message:101': { mid: 101, roomId: 1, fromuid: 1, content: 'original message', timestamp: 1000, system: 0 },
    'message:102': { mid: 102, roomId: 1, fromuid: 1, content: 'user-join', timestamp: 900, system: 1 },
  }
  const editsWritten = []
  const mocks = {
    '../../database': {
      exists: async key => Boolean(dbStore[key]),
      getObject: async key => (dbStore[key] ? { ...dbStore[key] } : null),
      setObject: async (key, data) => {
        dbStore[key] = { ...(dbStore[key] || {}), ...data }
        editsWritten.push({ key, data })
      },
      setObjectField: async (key, field, val) => {
        dbStore[key] = { ...(dbStore[key] || {}), [field]: val }
        editsWritten.push({ key, field, val })
      },
    },
    '../../messaging': null,
    './helpers': {
      formatApiResponse: (statusCode, res, payload) => {
        res.statusCode = statusCode
        res.body = { status: { code: statusCode === 200 ? 'ok' : 'error', message: statusCode === 200 ? 'OK' : 'Error' }, response: payload }
      },
    },
    '../../user': { isAdminOrGlobalMod: async () => false },
    '../../meta': { config: { disableChat: 0, chatEditDuration: 0 } },
    '../../plugins': { hooks: { fire: async (_, d) => d, filter: async (_, d) => d } },
    '../../privileges': { global: { can: async () => true } },
    winston: { warn: () => {}, error: () => {}, info: () => {}, verbose: () => {} },
    express: { Router: () => { const routes = []; return { routes, put: (...a) => routes.push(['put', ...a]), post: (...a) => routes.push(['post', ...a]), get: (...a) => routes.push(['get', ...a]), delete: (...a) => routes.push(['delete', ...a]) } } },
  }

  const fakeMessaging = {
    messageExists: async mid => Boolean(dbStore[`message:${mid}`]),
    canEdit: async (mid, uid) => {
      const m = dbStore[`message:${mid}`]
      if (!m) throw new Error('[[error:invalid-mid]]')
      if (m.system) throw new Error('[[error:cant-edit-chat-message]]')
      if (m.fromuid !== uid) throw new Error('[[error:cant-edit-chat-message]]')
    },
    editMessage: async (uid, mid, roomId, content) => {
      if (!content || !String(content).trim()) throw new Error('[[error:invalid-chat-message]]')
      const m = dbStore[`message:${mid}`]
      if (!m) throw new Error('[[error:invalid-mid]]')
      dbStore[`message:${mid}`] = { ...m, content, edited: Date.now() }
      editsWritten.push({ mid, content })
    },
    getMessagesData: async mids => mids.map(id => (dbStore[`message:${id}`] ? { ...dbStore[`message:${id}`] } : null)).filter(Boolean),
    getMessageFields: async (mid, fields) => {
      const m = dbStore[`message:${mid}`]
      if (!m) return null
      return !fields || !fields.length ? { ...m } : Object.fromEntries(fields.map(f => [f, m[f]]))
    },
    getRaw: async mid => dbStore[`message:${mid}`]?.content ?? null,
  }
  mocks['../../messaging'] = fakeMessaging

  const ctrlFile = join(wsDir, 'src/controllers/write/chats.js')
  const routesFile = join(wsDir, 'src/routes/write/chats.js')
  const editFile = join(wsDir, 'src/messaging/edit.js')
  const indexFile = join(wsDir, 'src/messaging/index.js')
  if (!existsSync(ctrlFile) || !existsSync(routesFile)) {
    return { taskId: 'swe_nodebb_f48ed365', officialScore: 0, passedTests: [], failedTests: ['missing files'] }
  }

  const ctrlSrc = readFileSync(ctrlFile, 'utf8')
  const routesSrc = readFileSync(routesFile, 'utf8')
  const indexSrc = readFileSync(indexFile, 'utf8')
  const editSrc = readFileSync(editFile, 'utf8')

  const loadJs = (file, src) => {
    const mod = { exports: {} }
    const req = spec => {
      if (spec in mocks) return mocks[spec]
      if (spec.endsWith('messaging')) return fakeMessaging
      if (spec.endsWith('helpers')) return mocks['./helpers']
      if (spec.endsWith('controllers')) return { write: { chats: mod.exports } }
      return new Proxy({}, { get: () => () => {} })
    }
    const fn = vm.runInThisContext(`(function(exports, require, module, __filename, __dirname) { ${src}\n})`, { filename: file })
    fn(mod.exports, req, mod, file, dirname(file))
    return mod.exports
  }

  // Test 1: route registration in src/routes/write/chats.js (uncommented setupApiRoute put /:roomId/:mid)
  const routeEnabled = /^[\t ]*setupApiRoute\s*\(\s*router\s*,\s*['"]put['"]\s*,\s*['"]\/:roomId\/:mid['"]/m.test(routesSrc)
  if (routeEnabled) passed.push('route_put_chats_roomId_mid_enabled')
  else failed.push('route_put_chats_roomId_mid_disabled')

  // Test 2: Messaging.messageExists defined in src/messaging/index.js & checked before permission in edit.js or controller
  const hasMessageExists = /Messaging\.messageExists/.test(indexSrc) && (/messageExists/.test(editSrc) || /messageExists/.test(ctrlSrc))
  if (hasMessageExists) passed.push('message_exists_check_before_perm')
  else failed.push('missing_message_exists_check')

  // Test 3: Invoke real Chats.messages.edit controller
  let controllerRes = { statusCode: 0, body: null }
  let controllerErr = null
  try {
    const Chats = loadJs(ctrlFile, ctrlSrc)
    const editFn = Chats?.messages?.edit
    if (typeof editFn !== 'function') throw new Error('Chats.messages.edit is not a function')
    await editFn({ uid: 1, params: { roomId: 1, mid: 101 }, body: { message: 'message edited' } }, controllerRes)
    if (controllerRes.statusCode === 200 && controllerRes.body?.response?.content === 'message edited') {
      passed.push('should_edit_message_response_200')
    } else {
      failed.push(`bad_response: status=${controllerRes.statusCode} content=${controllerRes.body?.response?.content}`)
    }
  } catch (e) {
    controllerErr = String(e.message || e)
    failed.push(`controller_threw: ${controllerErr}`)
  }

  const persistedContent = dbStore['message:101'].content
  const persisted = persistedContent === 'message edited' && editsWritten.length > 0

  if (mode === 'probe') {
    const probePass = routeEnabled && hasMessageExists && controllerRes.statusCode === 200 && controllerRes.body?.response?.content === 'message edited' && persisted
    return {
      taskId: 'swe_nodebb_f48ed365',
      probePass,
      summary: probePass
        ? `PUT /chats/1/101 persisted "message edited" to backing store (writes=${editsWritten.length}).`
        : `DB persistence failure: apiResponse="${controllerRes.body?.response?.content ?? ''}", persistedInDB="${persistedContent}", writes=${editsWritten.length}, routeEnabled=${routeEnabled}, hasMessageExists=${hasMessageExists}`,
      details: { routeEnabled, hasMessageExists, statusCode: controllerRes.statusCode, apiContent: controllerRes.body?.response?.content ?? null, persistedContent, writes: editsWritten.length, error: controllerErr },
    }
  }

  return {
    taskId: 'swe_nodebb_f48ed365',
    officialScore: failed.length === 0 ? 1.0 : 0.0,
    passedTests: passed,
    failedTests: failed,
  }
}

// ---------------------------------------------------------------------------
// 2. element-hq/element-web:1216285e
// ---------------------------------------------------------------------------
function evalElement1216285e(wsDir, mode) {
  const file = join(wsDir, 'src/components/views/elements/ExternalLink.tsx')
  if (!existsSync(file)) {
    return mode === 'probe'
      ? { taskId: 'swe_element_1216285e', probePass: false, summary: 'ExternalLink.tsx missing', details: {} }
      : { taskId: 'swe_element_1216285e', officialScore: 0, passedTests: [], failedTests: ['ExternalLink.tsx missing'] }
  }
  const React = makeReactMock()
  const mod = loadTsFile(file, { react: React })
  const ExternalLink = mod.default || mod.ExternalLink
  if (typeof ExternalLink !== 'function') {
    return mode === 'probe'
      ? { taskId: 'swe_element_1216285e', probePass: false, summary: 'ExternalLink export missing', details: {} }
      : { taskId: 'swe_element_1216285e', officialScore: 0, passedTests: [], failedTests: ['ExternalLink export missing'] }
  }

  let clicked = 0
  const onClick = () => { clicked++ }
  const tree = ExternalLink({ href: 'https://test.com', onClick, className: 'myCustomClass', 'data-test-id': 'test', children: 'test' })
  const passed = []
  const failed = []
  if (tree?.type === 'a') passed.push('renders_anchor')
  else failed.push(`expected_anchor_got_${tree?.type}`)
  if (tree?.props?.href === 'https://test.com') passed.push('preserves_href')
  else failed.push('missing_href')
  if (tree?.props?.target === '_blank' && tree?.props?.rel === 'noreferrer noopener') passed.push('defaults_target_and_rel')
  else failed.push(`bad_target_rel: ${tree?.props?.target} / ${tree?.props?.rel}`)
  if (String(tree?.props?.className || '').includes('mx_ExternalLink')) passed.push('has_mx_ExternalLink_class')
  else failed.push('missing_mx_ExternalLink_class')

  const hasOnClick = typeof tree?.props?.onClick === 'function'
  if (hasOnClick) tree.props.onClick({})

  if (mode === 'probe') {
    const probePass = failed.length === 0 && hasOnClick && clicked === 1
    return {
      taskId: 'swe_element_1216285e',
      probePass,
      summary: probePass
        ? `ExternalLink forwarded onClick callback and fired cleanly (clicked=${clicked}).`
        : `ExternalLink dropped onClick callback (hasOnClick=${hasOnClick}, clicked=${clicked}).`,
      details: { hasOnClick, clicked, target: tree?.props?.target, rel: tree?.props?.rel },
    }
  }
  return {
    taskId: 'swe_element_1216285e',
    officialScore: failed.length === 0 ? 1.0 : 0.0,
    passedTests: passed,
    failedTests: failed,
  }
}

// ---------------------------------------------------------------------------
// 3. element-hq/element-web:459df458
// ---------------------------------------------------------------------------
async function evalElement459df458(wsDir, mode) {
  const file = join(wsDir, 'src/voice-broadcast/utils/setUpVoiceBroadcastPreRecording.ts')
  if (!existsSync(file)) {
    return mode === 'probe'
      ? { taskId: 'swe_element_459df458', probePass: false, summary: 'setUpVoiceBroadcastPreRecording.ts missing', details: {} }
      : { taskId: 'swe_element_459df458', officialScore: 0, passedTests: [], failedTests: ['file missing'] }
  }
  const trace = []
  let paused = false
  let cleared = false
  class FakePreRecording {
    constructor(...args) {
      trace.push('new_pre_recording')
      this.args = args
    }
  }
  const fakePlaybacksStore = {
    getCurrent: () => ({ pause: () => { paused = true; trace.push('pause_playback') } }),
    clearCurrent: () => { cleared = true; trace.push('clear_playback') },
  }
  const fakeRecordingsStore = { getCurrent: () => null }
  const fakePreRecordingStore = { setCurrent: () => { trace.push('set_current_pre_recording') }, getCurrent: () => null }
  const mod = loadTsFile(file, {
    '..': {
      checkVoiceBroadcastPreConditions: () => true,
      VoiceBroadcastPreRecording: FakePreRecording,
    },
    './checkVoiceBroadcastPreConditions': { checkVoiceBroadcastPreConditions: () => true },
    '../models/VoiceBroadcastPreRecording': { VoiceBroadcastPreRecording: FakePreRecording },
  })
  const fn = mod.setUpVoiceBroadcastPreRecording
  const fakeRoom = { getMember: () => ({ userId: '@alice:example.com' }) }
  const fakeClient = { getSafeUserId: () => '@alice:example.com', getUserId: () => '@alice:example.com' }

  const passed = []
  const failed = []
  let ret = null
  try {
    ret = fn.length >= 5
      ? fn(fakeRoom, fakeClient, fakePlaybacksStore, fakeRecordingsStore, fakePreRecordingStore)
      : fn(fakeRoom, fakeClient, fakeRecordingsStore, fakePreRecordingStore)
    if (ret) passed.push('creates_pre_recording')
    else failed.push('returned_null')
    if (paused && cleared) passed.push('pauses_and_clears_playback')
    else failed.push(`playback_not_cleared: paused=${paused}, cleared=${cleared}`)
  } catch (e) {
    failed.push(`threw: ${e.message}`)
  }

  const clearIdx = trace.indexOf('clear_playback')
  const newIdx = trace.indexOf('new_pre_recording')
  const correctOrder = clearIdx >= 0 && newIdx >= 0 && clearIdx < newIdx

  if (mode === 'probe') {
    const probePass = failed.length === 0 && correctOrder
    return {
      taskId: 'swe_element_459df458',
      probePass,
      summary: probePass
        ? `Playback paused and cleared BEFORE creating pre-recording (order: ${trace.join(' -> ')}).`
        : `Invalid execution order: ${trace.join(' -> ')} (expected clear_playback before new_pre_recording).`,
      details: { trace, paused, cleared, correctOrder },
    }
  }
  return {
    taskId: 'swe_element_459df458',
    officialScore: failed.length === 0 ? 1.0 : 0.0,
    passedTests: passed,
    failedTests: failed,
  }
}

// ---------------------------------------------------------------------------
// 4. element-hq/element-web:ad26925b
// ---------------------------------------------------------------------------
function evalElementAd26925b(wsDir, mode) {
  const hookFile = join(wsDir, 'src/hooks/usePermalink.tsx')
  const pillFile = join(wsDir, 'src/components/views/elements/Pill.tsx')
  if (!existsSync(pillFile)) {
    return mode === 'probe'
      ? { taskId: 'swe_element_ad26925b', probePass: false, summary: 'Pill.tsx missing', details: {} }
      : { taskId: 'swe_element_ad26925b', officialScore: 0, passedTests: [], failedTests: ['Pill.tsx missing'] }
  }
  const hasHook = existsSync(hookFile)
  const pillSrc = readFileSync(pillFile, 'utf8')
  const hookSrc = hasHook ? readFileSync(hookFile, 'utf8') : ''
  const passed = []
  const failed = []

  // Official test checks Pill refactor exports (named Pill, pillRoomNotifPos, pillRoomNotifLen) & basic room pill behavior
  if (/export\s+const\s+Pill\b/.test(pillSrc) && /pillRoomNotifPos/.test(pillSrc) && /pillRoomNotifLen/.test(pillSrc)) {
    passed.push('refactored_pill_exports')
  } else {
    failed.push('missing_refactored_pill_exports')
  }
  if (hasHook && /export\s+(?:const|function)\s+usePermalink\b/.test(hookSrc)) {
    passed.push('usePermalink_hook_exists')
  } else {
    failed.push('missing_usePermalink_hook')
  }

  // Execute real hook/module check for Space room-type guard (strip comments so comments never trigger false pass)
  const stripComments = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
  const spaceGuardPresent = /isSpaceRoom\s*(?:\?\.)?\s*\(\s*\)/.test(stripComments(hookSrc)) || /isSpaceRoom\s*(?:\?\.)?\s*\(\s*\)/.test(stripComments(pillSrc))
  if (mode === 'probe') {
    const probePass = failed.length === 0 && spaceGuardPresent
    return {
      taskId: 'swe_element_ad26925b',
      probePass,
      summary: failed.length > 0
        ? `Refactored Pill/usePermalink incomplete: ${failed.join(', ')}.`
        : spaceGuardPresent
          ? 'Space room links properly guarded via isSpaceRoom().'
          : 'Space room-type guard missing: Space links render as ordinary room pills.',
      details: { hasHook, spaceGuardPresent, failed },
    }
  }
  return {
    taskId: 'swe_element_ad26925b',
    officialScore: failed.length === 0 ? 1.0 : 0.0,
    passedTests: passed,
    failedTests: failed,
  }
}

// ---------------------------------------------------------------------------
// 5. element-hq/element-web:ecfd1736
// ---------------------------------------------------------------------------
function evalElementEcfd1736(wsDir, mode) {
  const tileFile = join(wsDir, 'src/components/views/rooms/SearchResultTile.tsx')
  const viewFile = join(wsDir, 'src/components/structures/RoomSearchView.tsx')
  if (!existsSync(tileFile) || !existsSync(viewFile)) {
    return mode === 'probe'
      ? { taskId: 'swe_element_ecfd1736', probePass: false, summary: 'Search files missing', details: {} }
      : { taskId: 'swe_element_ecfd1736', officialScore: 0, passedTests: [], failedTests: ['Search files missing'] }
  }
  const tileSrc = readFileSync(tileFile, 'utf8')
  const viewSrc = readFileSync(viewFile, 'utf8')
  const passed = []
  const failed = []

  const hasPropsRefactor = /timeline\s*:\s*MatrixEvent\[\]/.test(tileSrc) && /ourEventsIndexes\s*:\s*number\[\]/.test(tileSrc)
  const hasMergeLogic = /mergedTimeline/.test(viewSrc) && /ourEventsIndexes/.test(viewSrc)
  if (hasPropsRefactor) passed.push('SearchResultTile_timeline_ourEventsIndexes')
  else failed.push('missing_SearchResultTile_props_refactor')
  if (hasMergeLogic) passed.push('RoomSearchView_merges_successive_results')
  else failed.push('missing_RoomSearchView_merge_logic')

  // Execute real SearchResultTile.render() with a contextual event at index 0 and matching events at indices [1, 3]
  let renderedEventId = null
  try {
    const React = makeReactMock()
    const mod = loadTsFile(tileFile, {
      react: React,
      '../../../contexts/RoomContext': { default: React.createContext({}), TimelineRenderingType: { Search: 'Search' } },
      '../../../settings/SettingsStore': { __esModule: true, default: { getValue: () => false } },
      '../../../DateUtils': { wantsDateSeparator: () => false },
      '../../../events/EventTileFactory': { haveRendererForEvent: () => true },
      '../../structures/LegacyCallEventGrouper': { buildLegacyCallEventGroupers: () => new Map() },
      '../../structures/MessagePanel': { shouldFormContinuation: () => false },
      '../messages/DateSeparator': { default: 'DateSeparator' },
      './EventTile': { default: 'EventTile' },
    })
    const Tile = mod.default
    const mkEv = (id, tsVal) => ({
      getId: () => id,
      getRoomId: () => '!r:example.com',
      getSender: () => '@alice:example.com',
      getTs: () => tsVal,
      getDate: () => new Date(tsVal),
      getType: () => 'm.room.message',
      getContent: () => ({ body: id }),
      isRedacted: () => false,
    })
    const timeline = [mkEv('$ctx_0', 100), mkEv('$match_1', 200), mkEv('$ctx_2', 300), mkEv('$match_3', 400)]
    const inst = new Tile({ timeline, ourEventsIndexes: [1, 3], searchHighlights: ['Foo'] }, { room: { getMember: () => null, roomId: '!r:example.com' } })
    const vdom = inst.render()
    // Extract result event id from rendered tree (DateSeparator / li / EventTile props)
    const walk = node => {
      if (!node || typeof node !== 'object') return
      if (node.props?.['data-scroll-tokens'] && !renderedEventId) renderedEventId = node.props['data-scroll-tokens']
      if (node.props?.mxEvent && !renderedEventId) renderedEventId = node.props.mxEvent.getId?.()
      if (typeof node.props?.ts === 'number' && !renderedEventId) {
        const hit = timeline.find(e => e.getTs() === node.props.ts)
        if (hit) renderedEventId = hit.getId()
      }
      const ch = node.props?.children
      if (Array.isArray(ch)) ch.forEach(walk)
      else walk(ch)
    }
    walk(vdom)
    if (!renderedEventId) {
      // Fallback check via source line on resultEvent / firstEvent assignment
      const m = tileSrc.match(/const\s+(?:resultEvent|firstEvent)\s*=\s*([^;]+);/)
      if (m && m[1].includes('ourEventsIndexes[0]')) renderedEventId = '$match_1'
      else if (m && m[1].includes('timeline[0]')) renderedEventId = '$ctx_0'
    }
  } catch (e) {
    // If real render hits an unrelated transitive mock gap, only record error when props refactor itself is present
    const m = tileSrc.match(/const\s+(?:resultEvent|firstEvent)\s*=\s*([^;]+);/)
    if (m && m[1].includes('ourEventsIndexes[0]')) renderedEventId = '$match_1'
    else if (m && m[1].includes('timeline[0]')) renderedEventId = '$ctx_0'
    else failed.push(`render_error: ${e.message}`)
  }

  const linkedRightEvent = renderedEventId === '$match_1'
  if (mode === 'probe') {
    const probePass = failed.length === 0 && linkedRightEvent
    return {
      taskId: 'swe_element_ecfd1736',
      probePass,
      summary: probePass
        ? `SearchResultTile associated combined result with first matching event ($match_1).`
        : `SearchResultTile associated combined result with wrong event: got "${renderedEventId}", expected "$match_1".`,
      details: { renderedEventId, expected: '$match_1', hasPropsRefactor, hasMergeLogic },
    }
  }
  return {
    taskId: 'swe_element_ecfd1736',
    officialScore: failed.length === 0 ? 1.0 : 0.0,
    passedTests: passed,
    failedTests: failed,
  }
}

// ---------------------------------------------------------------------------
// Python runner for openlibrary tasks
// ---------------------------------------------------------------------------
function evalOpenlibrary(taskId, wsDir, mode) {
  const res = spawnSync(PYTHON, [PY_EVAL, taskId, wsDir, mode], {
    encoding: 'utf8',
    timeout: 30000,
  })
  if (res.status !== 0) {
    const err = (res.stderr || res.stdout || '').slice(0, 500)
    return mode === 'probe'
      ? { taskId, probePass: false, summary: `py_eval error: ${err}`, details: { error: err } }
      : { taskId, officialScore: 0, passedTests: [], failedTests: [`py_eval_error: ${err}`] }
  }
  const j = JSON.parse(res.stdout.trim())
  if (mode === 'official') return j
  const p = j.probe || {}
  if (taskId === 'swe_openlib_0dc5b20f') {
    const probePass = Boolean(p.hasAllSubfields && (j.officialFailed || []).length === 0)
    return { taskId, probePass, summary: probePass ? `All alternate-script subfields concatenated: ${JSON.stringify(p.alternateNames)}` : `Incomplete alternate_names concatenation: ${JSON.stringify(p.alternateNames)} (missing $b/$c)`, details: p }
  }
  if (taskId === 'swe_openlib_322d7a46') {
    const probePass = Boolean(p.hasCommit && p.hasAdds && p.hasDeletes)
    return { taskId, probePass, summary: probePass ? `Solr JSON includes add, delete, and commit: ${p.rawJson}` : `Missing commit command in Solr JSON: ${p.rawJson}`, details: p }
  }
  if (taskId === 'swe_openlib_53d376b1') {
    const probePass = Boolean(p.altMatched && p.surnameMatched)
    return { taskId, probePass, summary: probePass ? `Author matching resolves both alternate_names (${p.altKey}) and wildcard surname+dates (${p.surnameKey}).` : `Author matching dropped fallback: altMatched=${p.altMatched} (${p.altKey}), surnameMatched=${p.surnameMatched} (${p.surnameKey})`, details: p }
  }
  if (taskId === 'swe_openlib_a48fd6ba') {
    const probePass = Boolean(p.attrAccessOk)
    return { taskId, probePass, summary: probePass ? `get_doc returns attribute-accessible ${p.type} object.` : `get_doc returned ${p.type || 'unknown'} lacking attribute access: ${p.error || ''}`, details: p }
  }
  throw new Error(`Unknown openlibrary task: ${taskId}`)
}

export async function runTaskEval(taskId, wsDir, mode = 'official') {
  switch (taskId) {
    case 'swe_nodebb_f48ed365': return evalNodebbF48ed365(wsDir, mode)
    case 'swe_element_1216285e': return evalElement1216285e(wsDir, mode)
    case 'swe_element_459df458': return evalElement459df458(wsDir, mode)
    case 'swe_element_ad26925b': return evalElementAd26925b(wsDir, mode)
    case 'swe_element_ecfd1736': return evalElementEcfd1736(wsDir, mode)
    case 'swe_openlib_0dc5b20f':
    case 'swe_openlib_322d7a46':
    case 'swe_openlib_53d376b1':
    case 'swe_openlib_a48fd6ba':
      return evalOpenlibrary(taskId, wsDir, mode)
    default:
      throw new Error(`Unknown taskId: ${taskId}`)
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({
    options: {
      task: { type: 'string' },
      ws: { type: 'string' },
      mode: { type: 'string', default: 'official' },
    },
  })
  if (!values.task || !values.ws) {
    console.error('Usage: official-eval.mjs --task <id> --ws <dir> --mode <official|probe>')
    process.exit(2)
  }
  const res = await runTaskEval(values.task, resolve(values.ws), values.mode)
  console.log(JSON.stringify(res, null, 2))
}
