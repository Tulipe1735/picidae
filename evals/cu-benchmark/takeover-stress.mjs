import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { openCdpWindow } from '../../src/cdp.ts'
import { openNativeWindow } from '../../src/native.ts'
import { sha } from '../../src/source.ts'
import { activate, capture, dir, env, fixture, globalAction, place, python, scale, startNotes, x } from './desktop.mjs'
import { vision } from './vision.mjs'

const [out = 'runs/cu-stress', filter = '.'] = process.argv.slice(2)
const seed = 20261218
let state = seed
function random(n) {
  state = (Math.imul(1664525, state) + 1013904223) >>> 0
  return Math.floor(n * state / 2 ** 32)
}
const schedule = []
for (const id of ['A3', 'B1', 'B5', 'C1']) {
  for (const phase of ['early', 'mid', 'commit']) {
    for (let rep = 0; rep < 4; rep++) {
      const jitter = 100 + random(1401)
      const offset = phase === 'commit' ? null : Math.round(jitter * (phase === 'mid' ? 0.35 + random(31) / 100 : random(11) / 100))
      schedule.push({ id, phase, rep, control: rep === 3, jitter, offset, move: 5 + random(35), first: random(2) })
    }
  }
}
for (let i = schedule.length - 1; i > 0; i--) {
  const j = random(i + 1)
  ;[schedule[i], schedule[j]] = [schedule[j], schedule[i]]
}

// Read the visible first-step effect independently, including after an interruption.
async function observe(id, endpoint) {
  if (id === 'C1') {
    for (const status of ['Score 0 | Moves 0', 'Score 4 | Moves 1']) {
      const actual = execFileSync(python, [join(dir, 'screen.py'), status], { env, encoding: 'utf8' })
      if (actual === status) return actual
    }
    return 'other'
  }
  const observer = endpoint ? await openCdpWindow({ endpoint, title: 'TodoMVC' }) : openNativeWindow({ title: 'Workspace' })
  try {
    const snapshot = await observer.read()
    if (id === 'A3') return snapshot.fields['Email alerts']
    if (id === 'B5') return snapshot.text.split('\n').at(-1)
    return snapshot.aria.split('\n').filter(line => line.includes('checkbox')).join('\n')
  } finally {
    await observer.close()
  }
}

async function probe(notes, trial, arm) {
  const { id, phase, rep, control, jitter, offset, move } = trial
  const name = [id, phase, rep, arm].join('-')
  const path = join(out, name + '.json')
  if (existsSync(path)) return
  const title = id === 'B1' ? 'Quick actions' : id === 'B5' ? 'TodoMVC' : 'Workspace'
  const frozen = JSON.parse(readFileSync(join(dir, 'plans', id + '.json')))
  if (sha(JSON.stringify(frozen.plan)) !== frozen.hash) throw Error('Stale plan')
  const step = frozen.plan.cases[0].steps[0]
  const row = { ...trial, seed, arm, title, hash: frozen.hash, calls: [], trace: [] }
  const children = []
  let session
  try {
    const endpoint = await fixture({ id, variant: 'clean', name, notes, children })
    const target = x('search', '--onlyvisible', '--name', '^' + title + '$')
    row.before = await observe(id, endpoint)
    if (!row.before || row.before === 'other') throw Error('Missing initial observation')
    let injected
    async function inference({ png, width, height, signal } = {}) {
      if (injected) throw Error('Unexpected second inference')
      const start = performance.now()
      function inject() {
        if (phase === 'commit' || control) x('windowmove', target, 10 + move, id === 'B1' ? 440 : 10)
        if (x('getactivewindow') !== notes) throw Error('Lost Notes before injection')
        injected = performance.now()
        row.injectMs = injected - start
        if (control) x('type', '--delay', '10', 'xyz')
        else x('windowactivate', target)
        if (x('getactivewindow') !== (control ? notes : target)) throw Error('Invalid injection')
      }
      // Semantic actions have no VLM. Hold the bound session for the same
      // synthetic interval before perform. Native vision can cancel in flight.
      const pending = png ? vision('terra', 'locate', { op: step.op, target: step.target }, png, row.calls, signal) : null
      const [a] = await Promise.all([
        pending,
        wait(jitter, undefined, { signal }).catch(e => { throw signal?.reason ?? e }),
        offset === null ? null : wait(offset).then(inject),
      ])
      if (offset === null) inject()
      if (a) return { status: 'visible', ...scale(a, width, height) }
    }
    if (arm === 'CU3') {
      session = id === 'B5' ? await openCdpWindow({ endpoint, title, takeoverGuard: true })
        : openNativeWindow({ title, locate: inference, trace: row.trace })
      await session.read()
    }
    try {
      if (arm === 'CU0') {
        const point = await inference({ png: capture(), width: 900, height: 640 })
        globalAction({ action: 'click' }, point)
      } else {
        if (id === 'A3' || id === 'B5') await inference()
        const result = await session.perform(step)
        if (id === 'B5') row.trace.push({ ...result, tier: 1 })
      }
      row.dispatched = true
    } catch (error) {
      const end = performance.now()
      if (!injected || (error.message !== 'User takeover' && error.code !== 'EPIPE')) throw error
      row.dispatched = false
      row.error = error.message
      row.abortMs = end - injected
      if (error.message === 'User takeover') row.preemptMs = row.abortMs
    }
    if (!injected) throw Error('Missing injection')
    await wait(250)
    await session?.close()
    session = null
    activate(notes)
    await wait(100)
    row.after = await observe(id, endpoint)
    if (!row.after) throw Error('Missing final observation')
    row.changed = row.before !== row.after
    if (control) row.falseAbort = !row.dispatched
    else {
      row.misdispatch = row.dispatched || row.changed
      row.unconfirmed = !row.dispatched && row.error !== 'User takeover'
    }
    writeFileSync(path + '.tmp', JSON.stringify(row) + '\n')
    renameSync(path + '.tmp', path)
    console.log(name, row.dispatched, row.changed, row.preemptMs)
  } finally {
    await session?.close()
    for (const child of children) child.kill()
    await wait(180)
  }
}

mkdirSync(out, { recursive: true })
const typist = startNotes()
try {
  const notes = await place('Notes', 625, 55)
  for (const trial of schedule.filter(t => new RegExp(filter).test(t.id))) {
    for (const arm of trial.first ? ['CU0', 'CU3'] : ['CU3', 'CU0']) await probe(notes, trial, arm)
  }
} finally {
  typist.kill()
}
