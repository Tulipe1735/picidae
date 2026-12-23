import type { InvariantPattern, PlanCase, PlanCheck, PlanStep, VerificationPlan } from './schemas.ts'
import { assertValidPlan } from './schemas.ts'

export function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export interface Arbitrary<T> {
  sample(rng: () => number): T
  boundaries(): T[]
  shrink(value: T): T[]
}

function uniqueByJson<T>(items: T[]): T[] {
  const seen = new Set<string>()
  const out: T[] = []
  for (const item of items) {
    const key = JSON.stringify(item)
    if (!seen.has(key)) {
      seen.add(key)
      out.push(item)
    }
  }
  return out
}

export const arb = {
  int(min: number, max: number): Arbitrary<number> {
    if (!Number.isInteger(min) || !Number.isInteger(max) || min > max) {
      throw Error(`Invalid int range [${min}, ${max}]`)
    }
    const target = min <= 0 && max >= 0 ? 0 : min > 0 ? min : max
    return {
      sample(rng) {
        return min + Math.floor(rng() * (max - min + 1))
      },
      boundaries() {
        const pts = [min, max]
        if (min <= 0 && max >= 0) pts.push(0)
        if (min <= 1 && max >= 1) pts.push(1)
        if (min <= -1 && max >= -1) pts.push(-1)
        return uniqueByJson(pts)
      },
      shrink(value) {
        if (value === target) return []
        const candidates: number[] = [target]
        const diff = value - target
        const half = target + Math.trunc(diff / 2)
        if (half !== value && half !== target) candidates.push(half)
        const step = value > target ? value - 1 : value + 1
        if (step !== value) candidates.push(step)
        return uniqueByJson(candidates.filter(v => v >= min && v <= max && v !== value))
      },
    }
  },

  float(min: number, max: number, decimals = 2): Arbitrary<number> {
    if (!Number.isFinite(min) || !Number.isFinite(max) || min > max) {
      throw Error(`Invalid float range [${min}, ${max}]`)
    }
    const scale = 10 ** decimals
    const round = (n: number) => Math.round(n * scale) / scale
    const target = min <= 0 && max >= 0 ? 0 : min > 0 ? min : max
    return {
      sample(rng) {
        return round(min + rng() * (max - min))
      },
      boundaries() {
        const pts = [round(min), round(max)]
        if (min <= 0 && max >= 0) pts.push(0)
        if (min <= 0.01 && max >= 0.01) pts.push(round(0.01))
        return uniqueByJson(pts)
      },
      shrink(value) {
        if (value === target) return []
        const candidates: number[] = [target]
        const intVal = Math.trunc(value)
        if (intVal !== value && intVal >= min && intVal <= max) candidates.push(intVal)
        const mid = round(target + (value - target) / 2)
        if (mid !== value) candidates.push(mid)
        return uniqueByJson(candidates.filter(v => v >= min && v <= max && v !== value))
      },
    }
  },

  boolean(): Arbitrary<boolean> {
    return {
      sample(rng) {
        return rng() >= 0.5
      },
      boundaries() {
        return [false, true]
      },
      shrink(value) {
        return value ? [false] : []
      },
    }
  },

  oneOf<T>(values: readonly T[]): Arbitrary<T> {
    if (!values.length) throw Error('oneOf requires at least one value')
    return {
      sample(rng) {
        return values[Math.floor(rng() * values.length)]
      },
      boundaries() {
        return uniqueByJson([values[0], values[values.length - 1]])
      },
      shrink(value) {
        const idx = values.findIndex(v => JSON.stringify(v) === JSON.stringify(value))
        return idx > 0 ? values.slice(0, idx) : []
      },
    }
  },

  string(opts: { minLength?: number; maxLength?: number; alphabet?: string } = {}): Arbitrary<string> {
    const minLength = opts.minLength ?? 0
    const maxLength = opts.maxLength ?? 16
    const alphabet = opts.alphabet ?? 'abcdefghijklmnopqrstuvwxyz0123456789'
    if (minLength < 0 || maxLength < minLength || !alphabet.length) throw Error('Invalid string arbitrary options')
    return {
      sample(rng) {
        const len = minLength + Math.floor(rng() * (maxLength - minLength + 1))
        let out = ''
        for (let i = 0; i < len; i++) out += alphabet[Math.floor(rng() * alphabet.length)]
        return out
      },
      boundaries() {
        const pts: string[] = []
        pts.push(alphabet[0].repeat(minLength))
        if (minLength === 0 && maxLength >= 1) pts.push(alphabet[0])
        pts.push(alphabet[0].repeat(Math.min(maxLength, minLength + 1)))
        return uniqueByJson(pts)
      },
      shrink(value) {
        const candidates: string[] = []
        if (value.length > minLength) {
          const half = Math.max(minLength, Math.floor(value.length / 2))
          candidates.push(value.slice(0, half))
          candidates.push(value.slice(0, value.length - 1))
          candidates.push(value.slice(1))
        }
        if (value.length > 0 && value[0] !== alphabet[0]) {
          candidates.push(alphabet[0] + value.slice(1))
        }
        return uniqueByJson(candidates.filter(s => s.length >= minLength && s !== value))
      },
    }
  },

  array<T>(item: Arbitrary<T>, opts: { minLength?: number; maxLength?: number } = {}): Arbitrary<T[]> {
    const minLength = opts.minLength ?? 0
    const maxLength = opts.maxLength ?? 6
    if (minLength < 0 || maxLength < minLength) throw Error('Invalid array arbitrary options')
    return {
      sample(rng) {
        const len = minLength + Math.floor(rng() * (maxLength - minLength + 1))
        return Array.from({ length: len }, () => item.sample(rng))
      },
      boundaries() {
        const itemBounds = item.boundaries()
        const first = itemBounds[0]
        const pts: T[][] = []
        pts.push(Array.from({ length: minLength }, () => first))
        if (minLength === 0 && maxLength >= 1) pts.push([first])
        return uniqueByJson(pts)
      },
      shrink(value) {
        const candidates: T[][] = []
        if (value.length > minLength) {
          if (minLength === 0) candidates.push([])
          const half = Math.max(minLength, Math.floor(value.length / 2))
          candidates.push(value.slice(0, half))
          for (let i = 0; i < value.length; i++) {
            candidates.push([...value.slice(0, i), ...value.slice(i + 1)])
          }
        }
        for (let i = 0; i < value.length; i++) {
          for (const shrunkItem of item.shrink(value[i])) {
            const copy = value.slice()
            copy[i] = shrunkItem
            candidates.push(copy)
          }
        }
        return uniqueByJson(
          candidates.filter(arr => arr.length >= minLength && JSON.stringify(arr) !== JSON.stringify(value)),
        )
      },
    }
  },

  record<T extends Record<string, unknown>>(shape: { [K in keyof T]: Arbitrary<T[K]> }): Arbitrary<T> {
    const keys = Object.keys(shape) as Array<keyof T>
    return {
      sample(rng) {
        const out = {} as T
        for (const k of keys) out[k] = shape[k].sample(rng)
        return out
      },
      boundaries() {
        const base = {} as T
        for (const k of keys) base[k] = shape[k].boundaries()[0]
        const pts: T[] = [base]
        for (const k of keys) {
          for (const b of shape[k].boundaries()) {
            pts.push({ ...base, [k]: b })
          }
        }
        return uniqueByJson(pts)
      },
      shrink(value) {
        const candidates: T[] = []
        for (const k of keys) {
          for (const shrunk of shape[k].shrink(value[k])) {
            candidates.push({ ...value, [k]: shrunk })
          }
        }
        return uniqueByJson(candidates)
      },
    }
  },
}

export type PropertyVerdict = boolean | { ok: boolean; message?: string }

export interface PropertyDef<T> {
  name: string
  pattern: InvariantPattern
  check: (input: T) => PropertyVerdict | Promise<PropertyVerdict>
}

export interface PropertyFailure<T> {
  property: string
  pattern: InvariantPattern
  seed: number
  runIndex: number
  originalInput: T
  minimalInput: T
  shrinkSteps: number
  message: string
}

export interface PropertyReport<T> {
  ok: boolean
  seed: number
  runs: number
  propertiesChecked: number
  warnings: string[]
  failure: PropertyFailure<T> | null
}

function normalizeVerdict(verdict: PropertyVerdict, name: string): { ok: boolean; message: string } {
  if (typeof verdict === 'boolean') {
    return { ok: verdict, message: verdict ? '' : `Property "${name}" failed` }
  }
  return { ok: verdict.ok, message: verdict.message || (verdict.ok ? '' : `Property "${name}" failed`) }
}

export function detectSinglePropertyWarnings(patterns: InvariantPattern[]): string[] {
  const warnings: string[] = []
  if (patterns.length === 1 && patterns[0] === 'boundary') {
    warnings.push(
      'Single boundary property without a companion consistency/roundTrip/idempotence property can be satisfied by trivial implementations (e.g. always returning 0).',
    )
  }
  return warnings
}

export async function checkProperties<T>(
  arbitrary: Arbitrary<T>,
  properties: PropertyDef<T>[],
  opts: { seed?: number; numRuns?: number; maxShrinkSteps?: number } = {},
): Promise<PropertyReport<T>> {
  if (!properties.length) throw Error('Provide at least one property to check')
  const seed = opts.seed ?? 1
  const numRuns = opts.numRuns ?? 50
  const maxShrinkSteps = opts.maxShrinkSteps ?? 100
  const rng = mulberry32(seed)
  const warnings = detectSinglePropertyWarnings(properties.map(p => p.pattern))

  const inputs: T[] = [...arbitrary.boundaries()]
  for (let i = 0; i < numRuns; i++) inputs.push(arbitrary.sample(rng))

  for (let runIndex = 0; runIndex < inputs.length; runIndex++) {
    const input = inputs[runIndex]
    for (const prop of properties) {
      const verdict = normalizeVerdict(await prop.check(input), prop.name)
      if (!verdict.ok) {
        let minimal = input
        let minimalMessage = verdict.message
        let shrinkSteps = 0
        while (shrinkSteps < maxShrinkSteps) {
          const candidates = arbitrary.shrink(minimal)
          let improved = false
          for (const candidate of candidates) {
            shrinkSteps++
            const sub = normalizeVerdict(await prop.check(candidate), prop.name)
            if (!sub.ok) {
              minimal = candidate
              minimalMessage = sub.message
              improved = true
              break
            }
            if (shrinkSteps >= maxShrinkSteps) break
          }
          if (!improved) break
        }
        return {
          ok: false,
          seed,
          runs: runIndex + 1,
          propertiesChecked: properties.length,
          warnings,
          failure: {
            property: prop.name,
            pattern: prop.pattern,
            seed,
            runIndex,
            originalInput: input,
            minimalInput: minimal,
            shrinkSteps,
            message: minimalMessage,
          },
        }
      }
    }
  }

  return {
    ok: true,
    seed,
    runs: inputs.length,
    propertiesChecked: properties.length,
    warnings,
    failure: null,
  }
}

export type ParamDomain =
  | { type: 'int'; min: number; max: number }
  | { type: 'float'; min: number; max: number; decimals?: number }
  | { type: 'boolean' }
  | { type: 'oneOf'; values: Array<string | number | boolean> }
  | { type: 'string'; minLength?: number; maxLength?: number; alphabet?: string }

export interface PropertyPlanSpec {
  intent: string
  path?: string
  seed?: number
  numRuns?: number
  params: Record<string, ParamDomain>
  steps: PlanStep[]
  checks: PlanCheck[]
}

function domainToArbitrary(domain: ParamDomain): Arbitrary<string | number | boolean> {
  switch (domain.type) {
    case 'int':
      return arb.int(domain.min, domain.max)
    case 'float':
      return arb.float(domain.min, domain.max, domain.decimals)
    case 'boolean':
      return arb.boolean()
    case 'oneOf':
      return arb.oneOf(domain.values)
    case 'string':
      return arb.string(domain)
  }
}

function interpolateTemplate(template: string, values: Record<string, string | number | boolean>): string {
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (full, key) =>
    Object.hasOwn(values, key) ? String(values[key]) : full,
  )
}

export function compilePropertyPlan(spec: PropertyPlanSpec): {
  plan: VerificationPlan
  seed: number
  boundaryCases: number
  randomCases: number
  totalCases: number
  warnings: string[]
} {
  const paramKeys = Object.keys(spec.params)
  if (!paramKeys.length) throw Error('Property plan requires at least one parameter domain')
  if (!spec.steps.length || !spec.checks.length) throw Error('Property plan requires steps and checks')

  const seed = spec.seed ?? 1
  const numRuns = spec.numRuns ?? 10
  const rng = mulberry32(seed)
  const shape: Record<string, Arbitrary<string | number | boolean>> = {}
  for (const key of paramKeys) shape[key] = domainToArbitrary(spec.params[key])
  const recordArb = arb.record(shape)

  const boundarySamples = recordArb.boundaries()
  const seen = new Set(boundarySamples.map(s => JSON.stringify(s)))
  const randomSamples: Array<Record<string, string | number | boolean>> = []
  let attempts = 0
  while (randomSamples.length < numRuns && attempts < numRuns * 5) {
    attempts++
    const candidate = recordArb.sample(rng)
    const key = JSON.stringify(candidate)
    if (!seen.has(key)) {
      seen.add(key)
      randomSamples.push(candidate)
    }
  }

  const allSamples = [...boundarySamples, ...randomSamples]
  const cases: PlanCase[] = allSamples.map((sample, idx) => {
    const label = paramKeys.map(k => `${k}=${JSON.stringify(sample[k])}`).join(', ')
    const tag = idx < boundarySamples.length ? 'boundary' : 'random'
    const steps: PlanStep[] = spec.steps.map(s => ({
      ...s,
      ...(s.value !== undefined ? { value: interpolateTemplate(s.value, sample) } : {}),
    }))
    const checks: PlanCheck[] = spec.checks.map(c => ({
      ...c,
      expected: interpolateTemplate(c.expected, sample),
      ...(c.atPath ? { atPath: interpolateTemplate(c.atPath, sample) } : {}),
    }))
    return {
      scenario: `property[${tag}#${idx + 1}] ${label}`,
      path: spec.path ?? '/',
      steps,
      checks,
      outcome: `property(${label})`,
    }
  })

  const patterns = spec.checks.map(c => c.invariant?.pattern).filter((p): p is InvariantPattern => Boolean(p))
  const warnings = detectSinglePropertyWarnings(patterns)
  const plan: VerificationPlan = { version: 1, intent: spec.intent, cases }
  assertValidPlan(plan)
  return {
    plan,
    seed,
    boundaryCases: boundarySamples.length,
    randomCases: randomSamples.length,
    totalCases: cases.length,
    warnings,
  }
}
