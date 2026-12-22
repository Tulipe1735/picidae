import { check, compile } from 'tla-ts'
import { ask, type ModelCall, object, str } from './model.ts'
import { assertValidPlan, type PlanStep, type VerificationPlan } from './schemas.ts'

interface Controls {
  intent: string
  path?: string
  actions: Record<string, PlanStep[]>
  observe: Record<string, { kind: 'value' | 'checked' | 'exact' | 'path'; target?: string; template?: string }>
}

export async function draftOracle(call: ModelCall, controls: Controls) {
  const answer = await ask<{ source: string }>(
    call,
    'Translate the intent to a finite tla-ts model. Return only TypeScript in source. Use top-level let variables with the supplied names and scalar initializers. For each action export a zero-argument arrow with a block assigning state on every branch (use ternary assignment even for a no-op). Export at least one named boolean arrow invariant. No imports, randomness, time, loops, parameters or I/O.',
    { intent: controls.intent, actions: Object.keys(controls.actions), variables: Object.keys(controls.observe) },
    object({ source: str }),
  )
  return answer.source
}

export async function explore(source: string, controls: Controls) {
  const { intent, actions, observe, path } = controls
  const variables = Object.entries(observe)
  const names = Object.keys(actions)
  if (
    !variables.length ||
    !names.length ||
    Object.values(actions).some(steps => !Array.isArray(steps) || !steps.length)
  )
    throw Error('Provide actions with steps and observable state variables')
  // Compile in memory. Never import or directly execute generated TypeScript.
  const spec = await compile({ source, fileName: 'oracle.tla.ts', files: new Map() })
  const invariants = [...spec.config.matchAll(/^INVARIANT (.+)$/gm)].map(m => m[1])
  if (!invariants.length) throw Error('Expected at least one exported invariant')
  const paths = new Map<bigint, string[]>()
  const edges = new Map<bigint, Set<string>>()
  const cases: VerificationPlan['cases'] = []
  const result = await check({
    ...spec,
    workers: 1,
    seed: 1n,
    stateGraph: {
      addInitialState(state) {
        if (paths.size) throw Error('Expected one initial state')
        paths.set(state.fingerprint, [])
      },
      addStep(from, to, action) {
        const prefix = paths.get(from.fingerprint)
        if (!prefix || !action || !Object.hasOwn(actions, action.name))
          throw Error('Unbound transition: ' + action?.name)
        if (cases.length >= 4096 || prefix.length >= 128) throw Error('Model exceeds trace budget')
        const seen = edges.get(from.fingerprint) ?? new Set<string>()
        if (seen.has(action.name)) throw Error('Ambiguous action: ' + action.name)
        seen.add(action.name)
        edges.set(from.fingerprint, seen)
        const trace = [...prefix, action.name]
        if (!paths.has(to.fingerprint)) paths.set(to.fingerprint, trace)
        const state = to.getAlias()
        const scenario = trace.join(' → ')
        const checks = variables.map(([key, { kind, target = '', template = '{value}' }]) => {
          const value = state?.[key]
          if (!state || !Object.hasOwn(state, key) || !['string', 'number', 'boolean'].includes(typeof value))
            throw Error('Expected observable scalar: ' + key)
          if (
            !['exact', 'value', 'checked', 'path'].includes(kind) ||
            !template.includes('{value}') ||
            (['checked', 'value'].includes(kind) && !target)
          )
            throw Error('Invalid observation: ' + key)
          return { kind, target, expected: template.replaceAll('{value}', () => String(value)), basis: key }
        })
        cases.push({
          scenario,
          path: path ?? '/',
          steps: trace.flatMap(name => actions[name]),
          checks,
          outcome: scenario,
        })
      },
    },
  })
  if (result.status !== 'success' || result.queuedStates || result.distinctStates !== paths.size) {
    const violation = result.violation
    throw Error(
      [
        result.status,
        violation?.name,
        violation?.trace.map(s => s.action ?? 'Init').join(' → '),
        result.failure?.message,
      ]
        .filter(Boolean)
        .join(' '),
    )
  }
  for (const id of paths.keys()) {
    if (edges.get(id)?.size !== names.length)
      throw Error('Incomplete action coverage. Assign explicitly on no-op branches.')
  }
  const plan: VerificationPlan = { version: 1, intent, cases }
  assertValidPlan(plan)
  return { plan, states: paths.size, traces: cases.length, invariants }
}
