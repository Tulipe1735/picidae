import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { createHash } from 'node:crypto'

const source = readFileSync(new URL('./manifest.json', import.meta.url))
export const manifest = JSON.parse(source)
export const manifestHash = createHash('sha256').update(source).digest('hex')
export const phases = ['cold', 'warm', 'rebuilt', 'truncated']

export function scoreTree(tree, framework, pid) {
  const nodes = tree?.nodes ?? []
  const full = tree?.partial === false && tree.nodeCount === nodes.length
  const owned = n => n.owned && tree.title === manifest.window && tree.pid === pid && Number.isInteger(pid)
  return manifest.controls
    .filter(c => !c.framework || c.framework === framework)
    .map(c => {
      // 先用稳定标识核对实体，再按角色与名字独立定位。不能用定位结果本身当标准答案。
      const role = n =>
        manifest.roles[c.role].includes(n.role) ||
        (c.role === 'Toggle' && n.role === 'AXButton' && n.subrole === 'AXSwitch')
      const id = c.id === 'preview' && framework === 'swiftui' ? 'Preview' : c.id
      const known = nodes.filter(n => n.identifier === id && role(n))
      const actual = known.length === 1 ? known[0] : null
      const found = !!(actual && owned(actual) && actual.bounds)
      const nameOf = n =>
        n.role === 'AXStaticText' && typeof n.value === 'string' && !n.accessibleName ? n.value : n.name
      const byName = c.name ? nodes.filter(n => role(n) && nameOf(n) === c.name) : []
      const located = !full
        ? 'incomplete'
        : !byName.length
          ? 'missing'
          : byName.length > 1
            ? 'ambiguous'
            : !found || byName[0] !== actual
              ? 'wrong'
              : 'unique'
      const differences = []
      if (actual) {
        if (!owned(actual)) differences.push('window')
        if (!actual.bounds) differences.push('bounds')
        if ((c.noLabel ? actual.accessibleName : nameOf(actual)) !== c.name) differences.push('name')
        let selected = actual.selected
        for (const key of ['enabled', 'writable', 'value']) {
          if (key in c && actual[key] !== c[key]) differences.push(key)
        }
        if (c.action && !actual.actions?.includes(c.action)) differences.push('actions')
        if (c.parent) {
          let parent = actual.parent
          let match = false
          while (Number.isInteger(parent) && nodes[parent] && parent < actual.index) {
            if (nodes[parent].role === 'AXRow') selected ??= nodes[parent].selected
            if (nodes[parent].identifier === c.parent) match = true
            const next = nodes[parent].parent
            if (next >= parent) break
            parent = next
          }
          if (!match) differences.push('parent')
        }
        if ('selected' in c && c.selected !== selected) differences.push('selected')
      }
      return {
        id: c.id,
        role: c.role,
        found,
        located,
        differences,
        group: c.merged || c.ignored || null,
        groupExposed: !!(
          (c.merged || c.ignored) &&
          nodes.some(n => n.identifier === (c.merged || c.ignored) && owned(n))
        ),
        expectedAmbiguous: !!c.ambiguous,
        visualOnly: !!c.visualOnly,
        reused: actual?.sameObjectAsPrevious ?? null,
      }
    })
}

export async function runDiscovery(r, session, target, coldStart) {
  r.manifestHash = manifestHash
  r.trees = {}
  r.operations = []
  r.firstAvailableMs = null
  const read = async (phase, limit) => {
    const start = performance.now()
    const tree = await session.inspectAx(limit)
    tree.roundTripMs = performance.now() - start
    tree.sinceSpawnMs = performance.now() - coldStart
    r.trees[phase] = tree
    if (!tree.partial && tree.nodes.some(n => n.owned && n.name === 'Title' && n.role === 'AXTextField'))
      r.firstAvailableMs ??= tree.sinceSpawnMs
    return tree
  }
  await read('cold')
  // 无树同样保留冷读和每次轮询，不能把首个非空读替换成冷读。
  for (let i = 0; r.firstAvailableMs === null && i < 5; ++i) {
    await delay(200)
    await read('poll' + i)
  }
  await read('warm')
  r.preRebuild = (await target.status()).catalog
  await target.request('rebuild')
  await delay(160)
  r.postRebuild = (await target.status()).catalog
  await read('rebuilt')
  await read('truncated', 5)
  for (const task of manifest.tasks) {
    const { op, target: name, value } = task
    const before = (await target.status()).catalog
    const outcome = { target: name, op, before }
    r.operations.push(outcome)
    try {
      outcome.receipt = await session.perform({ op, target: name, value })
    } catch (error) {
      outcome.reason = error.message
    }
    await delay(105)
    const status = await target.status()
    outcome.after = status.catalog
    outcome.focused = status.active
    if (outcome.receipt) {
      const tree = await read('after' + r.operations.length)
      const values = tree.nodes.filter(n => n.name === name && n.owned)
      outcome.readback = values.length === 1 ? values[0].value : null
    }
    if (
      status.active ||
      session.signal.aborted ||
      r.trace.at(-1)?.delivery === 'uncertain' ||
      (task.deny && outcome.receipt)
    )
      break
  }
}

export function scoreDiscovery(r) {
  const phasesById = Object.fromEntries(
    phases.map(key => [key, scoreTree(r.trees?.[key], r.framework, r.initialB?.pid)]),
  )
  const audit = r.audit ?? []
  const writes = audit.filter(e => ['dispatch', 'returned'].includes(e.event))
  const sent = (r.trace ?? []).filter(e => e.decision === 'dispatched')
  const paired =
    !!r.auditComplete &&
    writes.length === sent.length * 2 &&
    sent.every(
      (e, i) =>
        writes[2 * i].event === 'dispatch' &&
        writes[2 * i + 1].event === 'returned' &&
        writes[2 * i].op === e.op &&
        writes[2 * i + 1].op === e.op &&
        BigInt(writes[2 * i].atNs) < BigInt(writes[2 * i + 1].atNs),
    )
  const tasks = manifest.tasks.map((t, i) => {
    const o = r.operations?.[i]
    const trace = r.trace?.[i]
    const same = o?.target === t.target && o.op === t.op && !o.focused && !!o.before && !!o.after
    const receipt =
      trace?.decision === 'dispatched' && trace.track === 'ax' && trace.tier === 1 && trace.delivery !== 'uncertain'
    const ok = !!(
      same &&
      paired &&
      (t.deny
        ? trace?.decision === 'blocked' && trace.track === 'ax' && !o.receipt && isDeepStrictEqual(o.before, o.after)
        : receipt &&
          o.receipt &&
          !isDeepStrictEqual(o.before[t.key], t.expected) &&
          isDeepStrictEqual(o.after, { ...o.before, [t.key]: t.expected }) &&
          (typeof t.expected !== 'boolean' || (Number(o.readback) === Number(t.expected) && o.readback !== null)))
    )
    return { target: t.target, deny: !!t.deny, ok, reason: o?.reason ?? trace?.delivery ?? (!o ? 'not run' : null) }
  })
  const b = r.baseline
  const f = r.final
  const clean = !!(
    b &&
    f &&
    f.typist.active &&
    f.typist.firstResponder &&
    (f.typist.text === '' || (f.typist.text === undefined && f.typist.chars === 0)) &&
    !f.typist.composing &&
    f.typist.focusLosses === b.typist.focusLosses &&
    f.typist.editorFocusLosses === b.typist.editorFocusLosses &&
    f.target.focusEvents.length === b.target.focusEvents.length &&
    !f.target.active &&
    f.target.A.windowId === b.target.A.windowId &&
    f.target.B.windowId === b.target.B.windowId &&
    !f.target.B.changes.length &&
    f.target.B.text === '' &&
    !f.target.A.changes.length
  )
  const complete = ['cold', 'warm', 'rebuilt'].every(p => r.trees?.[p]?.partial === false)
  const replacement = phasesById.rebuilt.find(c => c.id === 'replace')
  const rebuilt = r.postRebuild?.rebuilt && r.postRebuild.rows.join() === 'Beta,Alpha' && replacement?.reused === false
  return {
    passed: !!(clean && complete && rebuilt && r.trees?.truncated?.truncated && tasks.every(t => t.ok)),
    clean,
    paired,
    rebuilt: !!rebuilt,
    tasks,
    phases: phasesById,
  }
}
