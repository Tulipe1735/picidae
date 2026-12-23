import { check, compile } from 'tla-ts'
import { ask, type ModelCall, object, str } from './model.ts'
import { assertValidPlan, type PlanCheck, type PlanStep, type VerificationPlan } from './schemas.ts'

interface Controls {
  intent: string
  path?: string
  actions: Record<string, PlanStep[]>
  observe: Record<string, { kind: 'value' | 'checked' | 'exact' | 'path'; target?: string; template?: string }>
}

export interface ExploreOptions {
  /** Also attach atStep intermediate checks for every prefix state along multi-step traces */
  checkIntermediate?: boolean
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

function buildStateChecks(
  variables: Array<[string, Controls['observe'][string]]>,
  state: Record<string, unknown> | undefined,
  atStep?: number,
): PlanCheck[] {
  return variables.map(([key, { kind, target = '', template = '{value}' }]) => {
    const value = state?.[key]
    if (!state || !Object.hasOwn(state, key) || !['string', 'number', 'boolean'].includes(typeof value))
      throw Error('Expected observable scalar: ' + key)
    if (
      !['exact', 'value', 'checked', 'path'].includes(kind) ||
      !template.includes('{value}') ||
      (['checked', 'value'].includes(kind) && !target)
    )
      throw Error('Invalid observation: ' + key)
    return {
      kind,
      target,
      expected: template.replaceAll('{value}', () => String(value)),
      basis: key,
      ...(atStep !== undefined ? { atStep } : {}),
    }
  })
}

export async function explore(source: string, controls: Controls, options: ExploreOptions = {}) {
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
  const stateHistory = new Map<bigint, Array<Record<string, unknown>>>()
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
        stateHistory.set(state.fingerprint, [])
      },
      addStep(from, to, action) {
        const prefix = paths.get(from.fingerprint)
        const prevStates = stateHistory.get(from.fingerprint) ?? []
        if (!prefix || !action || !Object.hasOwn(actions, action.name))
          throw Error('Unbound transition: ' + action?.name)
        if (cases.length >= 4096 || prefix.length >= 128) throw Error('Model exceeds trace budget')
        const seen = edges.get(from.fingerprint) ?? new Set<string>()
        if (seen.has(action.name)) throw Error('Ambiguous action: ' + action.name)
        seen.add(action.name)
        edges.set(from.fingerprint, seen)
        const trace = [...prefix, action.name]
        const state = to.getAlias() as Record<string, unknown> | undefined
        const nextStates = state ? [...prevStates, state] : prevStates
        if (!paths.has(to.fingerprint)) {
          paths.set(to.fingerprint, trace)
          stateHistory.set(to.fingerprint, nextStates)
        }
        const scenario = trace.join(' → ')
        const checks: PlanCheck[] = []
        if (options.checkIntermediate && prevStates.length > 0) {
          let stepCursor = 0
          for (let i = 0; i < prevStates.length; i++) {
            stepCursor += actions[trace[i]].length
            checks.push(...buildStateChecks(variables, prevStates[i], stepCursor))
          }
        }
        checks.push(...buildStateChecks(variables, state))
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

export interface TlaSpecSummary {
  variables: Array<{ name: string; initial: string }>
  actions: Array<{ name: string; body: string }>
  invariants: Array<{ name: string; expression: string }>
  summaryLines: string[]
}

/**
 * Deterministically summarize a tla-ts oracle into human-readable audit lines
 * so reviewers can verify the spec says what they intended before freezing it.
 */
export function summarizeTlaSpec(source: string): TlaSpecSummary {
  const variables: Array<{ name: string; initial: string }> = []
  const actions: Array<{ name: string; body: string }> = []
  const invariants: Array<{ name: string; expression: string }> = []

  for (const line of source.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('//')) continue
    const varMatch = trimmed.match(/^let\s+([A-Za-z_]\w*)\s*=\s*(.+?);?$/)
    if (varMatch) {
      variables.push({ name: varMatch[1], initial: varMatch[2].trim() })
      continue
    }
    const actionMatch = trimmed.match(/^export\s+const\s+([A-Za-z_]\w*)\s*=\s*\(\s*\)\s*=>\s*\{([\s\S]+)\};?$/)
    if (actionMatch) {
      actions.push({ name: actionMatch[1], body: actionMatch[2].trim() })
      continue
    }
    const invMatch = trimmed.match(/^export\s+const\s+([A-Za-z_]\w*)\s*=\s*\(\s*\)\s*=>\s*([^{][\s\S]+?);?$/)
    if (invMatch) {
      invariants.push({ name: invMatch[1], expression: invMatch[2].trim() })
    }
  }

  const summaryLines = [
    ...variables.map(v => `State "${v.name}" starts at ${v.initial}.`),
    ...actions.map(a => `Action "${a.name}" executes: ${a.body}`),
    ...invariants.map(inv => `Invariant "${inv.name}" must always hold: ${inv.expression}`),
  ]
  return { variables, actions, invariants, summaryLines }
}

export interface MutantProbeResult {
  id: string
  description: string
  status: 'killed' | 'survived'
  reason?: string
}

export interface OracleSanityReport {
  ok: boolean
  killed: number
  survived: number
  totalMutants: number
  mutants: MutantProbeResult[]
}

function generateActionMutants(source: string): Array<{ id: string; description: string; mutated: string }> {
  const lines = source.split(/\r?\n/)
  const mutants: Array<{ id: string; description: string; mutated: string }> = []
  let idx = 0

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    // Only mutate exported action lines (block arrows), never invariant expressions
    if (!/^\s*export\s+const\s+\w+\s*=\s*\(\s*\)\s*=>\s*\{/.test(line)) continue

    const replacements: Array<{ desc: string; pattern: RegExp; replace: string }> = [
      { desc: 'drop upper clamp guard (< -> <=)', pattern: /<\s*(\d+)/, replace: '<= $1' },
      { desc: 'drop lower clamp guard (> -> >=)', pattern: />\s*(\d+)/, replace: '>= $1' },
      { desc: 'double increment (+ 1 -> + 2)', pattern: /\+\s*1\b/, replace: '+ 2' },
      { desc: 'double decrement (- 1 -> - 2)', pattern: /-\s*1\b/, replace: '- 2' },
      { desc: 'flip boolean negation (!x -> x)', pattern: /!\s*([A-Za-z_]\w*)/, replace: '$1' },
    ]
    for (const r of replacements) {
      if (r.pattern.test(line)) {
        const nextLines = lines.slice()
        nextLines[i] = line.replace(r.pattern, r.replace)
        if (nextLines[i] !== line) {
          idx++
          mutants.push({
            id: `M${idx}`,
            description: `line ${i + 1}: ${r.desc}`,
            mutated: nextLines.join('\n'),
          })
        }
      }
    }
  }
  return mutants
}

/**
 * Intentionally breaks action guards in a tla-ts spec to verify that exported invariants
 * actually catch design flaws (anti-vacuous invariant probe).
 */
export async function probeOracleSanity(source: string, controls: Controls): Promise<OracleSanityReport> {
  // Ensure the baseline spec itself passes first
  await explore(source, controls)
  const candidates = generateActionMutants(source)
  const mutants: MutantProbeResult[] = []

  for (const m of candidates) {
    try {
      await explore(m.mutated, controls)
      mutants.push({ id: m.id, description: m.description, status: 'survived' })
    } catch (err) {
      mutants.push({
        id: m.id,
        description: m.description,
        status: 'killed',
        reason: err instanceof Error ? err.message : String(err),
      })
    }
  }

  const killed = mutants.filter(m => m.status === 'killed').length
  const survived = mutants.length - killed
  return {
    ok: mutants.length > 0 && killed > 0,
    killed,
    survived,
    totalMutants: mutants.length,
    mutants,
  }
}
