import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { ExecutionContext, OracleEvolutionMetadata, PlanCase, PlanCheck, VerificationPlan } from './schemas.ts'

export interface OracleSpec {
  version: 1
  intent: string
  intentId?: string
  intentHash?: string
  executionContext?: ExecutionContext
  oracleEvolution?: OracleEvolutionMetadata
  cases: { outcome?: string; oracle: PlanCheck[] }[]
}

export interface Bindings {
  revision?: string
  snapshot?: string
  window?: string
  healHistory?: VerificationPlan['healHistory']
  intent?: never
  cases: Array<
    Pick<PlanCase, 'path' | 'window' | 'steps' | 'citations' | 'trigger' | 'scenario'> & {
      checks?: never
      oracle?: never
      outcome?: never
    }
  >
}

export function computeOracleHash(plan: Pick<VerificationPlan, 'version' | 'intent' | 'cases'>): string {
  const canonical = {
    version: plan.version,
    intent: plan.intent,
    cases: plan.cases.map(({ outcome, checks }) => ({
      ...(outcome !== undefined ? { outcome } : {}),
      oracle: checks,
    })),
  }
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex').slice(0, 24)
}

export function assertOracleUnchanged(plan: VerificationPlan, expectedHash?: string): string {
  const actual = computeOracleHash(plan)
  const target = expectedHash ?? plan.oracleEvolution?.oracleHash
  if (target && actual !== target) {
    throw Error(`Oracle integrity violation: expected hash ${target}, got ${actual}`)
  }
  return actual
}

/**
 * Enforce Monotonic RSI evolution (O_t -> O_{t+1}):
 * - Every prior case and every prior check must be preserved without deletion or weakening.
 * - New evolution must strictly add at least one new check (or new case with checks).
 * - If oracleEvolution metadata is present on nextPlan, its lineage must chain from prevPlan.
 */
export function assertMonotonicEvolution(
  prevPlan: VerificationPlan,
  nextPlan: VerificationPlan,
): { prevHash: string; nextHash: string; addedCheckCount: number } {
  const prevHash = assertOracleUnchanged(prevPlan)
  const nextHash = computeOracleHash(nextPlan)
  if (nextPlan.intent !== prevPlan.intent) {
    throw Error('Monotonic RSI violation: intent changed; use INTENT_EVOLVED regeneration instead')
  }
  if (nextPlan.cases.length < prevPlan.cases.length) {
    throw Error('Monotonic RSI violation: cannot drop existing verification cases')
  }
  let addedCheckCount = 0
  for (let i = 0; i < prevPlan.cases.length; i++) {
    const prevChecks = prevPlan.cases[i].checks
    const nextChecks = nextPlan.cases[i].checks
    if (nextChecks.length < prevChecks.length) {
      throw Error(`Monotonic RSI violation: case ${i + 1} lost checks (${prevChecks.length} -> ${nextChecks.length})`)
    }
    for (const prevCheck of prevChecks) {
      const preserved = nextChecks.some(nextCheck => isDeepStrictEqual(prevCheck, nextCheck))
      if (!preserved) {
        throw Error(
          `Monotonic RSI violation: case ${i + 1} dropped or weakened prior check ${prevCheck.kind}(${prevCheck.target})`,
        )
      }
    }
    addedCheckCount += nextChecks.length - prevChecks.length
  }
  for (let i = prevPlan.cases.length; i < nextPlan.cases.length; i++) {
    addedCheckCount += nextPlan.cases[i].checks.length
  }
  if (addedCheckCount <= 0 || nextHash === prevHash) {
    throw Error('Monotonic RSI violation: evolution must add at least one new check')
  }
  if (nextPlan.oracleEvolution) {
    const prevGen = prevPlan.oracleEvolution?.generation ?? 1
    if (nextPlan.oracleEvolution.parentOracleHash !== prevHash) {
      throw Error(
        `Monotonic RSI lineage violation: expected parentOracleHash=${prevHash}, got ${nextPlan.oracleEvolution.parentOracleHash}`,
      )
    }
    if (nextPlan.oracleEvolution.generation !== prevGen + 1) {
      throw Error(
        `Monotonic RSI lineage violation: expected generation=${prevGen + 1}, got ${nextPlan.oracleEvolution.generation}`,
      )
    }
    if (nextPlan.oracleEvolution.oracleHash !== nextHash) {
      throw Error(
        `Monotonic RSI lineage violation: expected oracleHash=${nextHash}, got ${nextPlan.oracleEvolution.oracleHash}`,
      )
    }
  }
  return { prevHash, nextHash, addedCheckCount }
}

export function splitPlan(plan: VerificationPlan): { spec: OracleSpec; bindings: Bindings } {
  const {
    version,
    intent,
    intentId,
    intentHash,
    executionContext,
    oracleEvolution,
    cases,
    revision,
    snapshot,
    window,
    healHistory,
  } = plan
  return {
    spec: {
      version,
      intent,
      intentId,
      intentHash,
      ...(executionContext ? { executionContext } : {}),
      ...(oracleEvolution ? { oracleEvolution } : {}),
      cases: cases.map(({ outcome, checks }) => ({ outcome, oracle: checks })),
    },
    bindings: {
      revision,
      snapshot,
      window,
      healHistory,
      cases: cases.map(({ path, window, steps, citations, trigger, scenario }) => ({
        path,
        window,
        steps,
        citations,
        trigger,
        scenario,
      })),
    },
  }
}

export function assemble(spec: OracleSpec, bindings: Bindings): VerificationPlan {
  if (spec.cases.length !== bindings.cases.length) throw Error('Oracle and binding case counts differ')
  if (spec.cases.some(c => !Array.isArray(c.oracle))) throw Error('Missing oracle')
  return {
    ...bindings,
    ...spec,
    cases: spec.cases.map(({ outcome, oracle }, i) => ({ ...bindings.cases[i], outcome, checks: oracle })),
  }
}

export function bundleDir(path: string) {
  if (statSync(path).isDirectory()) return path
  if (['bindings.json', 'oracle.spec'].includes(basename(path))) return dirname(path)
  return null
}

export function readPlan(path: string): VerificationPlan {
  const dir = bundleDir(path)
  const read = (file: string) => JSON.parse(readFileSync(file, 'utf8'))
  if (!dir) return read(path)
  return assemble(read(join(dir, 'oracle.spec')), read(join(dir, 'bindings.json')))
}

export function reportPlan(dir: string) {
  return ['oracle.spec', 'plan.json'].map(file => join(dir, file)).find(file => existsSync(file))
}

function replace(file: string, value: unknown) {
  const temp = file + '.' + process.pid + '.tmp'
  writeFileSync(temp, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' })
  renameSync(temp, file)
}

function saveBindings(dir: string, bindings: Bindings) {
  replace(join(dir, 'bindings.json'), bindings)
}

export function savePlan(dir: string, plan: VerificationPlan) {
  mkdirSync(dir, { recursive: true })
  const { spec, bindings } = splitPlan(plan)
  replace(join(dir, 'oracle.spec'), spec)
  saveBindings(dir, bindings)
}

export function persistRepair(path: string, bindings: Bindings) {
  const dir = bundleDir(path)
  if (!dir) throw Error('Legacy plan is read-only. Run peck split --plan FILE --out NEW_DIR first.')
  saveBindings(dir, bindings)
}
