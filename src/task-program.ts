import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { z } from 'zod'
import type { ActiveEvidence } from './active-probes.ts'
import { ask, type ModelCall } from './model.ts'
import { evaluate } from './oracle.ts'
import type { EvaluatedCheck, Observation, PlanCheck } from './schemas.ts'

const probe = z.strictObject({
  backend: z.enum(['rust-atspi', 'ego', 'guest-tab']),
  resource: z.string().min(1).max(512),
  target: z.string().max(128),
})
const condition = z.strictObject({
  requirement: z.string().trim().min(1),
  kind: z.enum(['value', 'exact', 'checked', 'lt', 'lte', 'gt', 'gte', 'meaning', 'visual']),
  source: z.string().max(512),
  expected: z.string().trim().min(1),
})
const logic = z.strictObject({ probes: z.array(probe).max(3), conditions: z.array(condition).min(1).max(32) })
const schema = z.strictObject({
  version: z.literal(1),
  intent: z.string().min(1),
  revision: z.number().int().nonnegative(),
  parent: z.string().nullable(),
  counterexamples: z.array(z.string()),
  ...logic.shape,
})
export type TaskProgram = z.infer<typeof schema>
export type Binding = TaskProgram['probes'][number]
export type TaskFacts = Record<string, unknown>
export const digest = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex')

const instruction = `Compile the task intent into reusable probes and independent conditions. Never infer expected values from a candidate. Cover every constraint. Use literal field equality (value), checked booleans, exact line (exact), or numeric lt/lte/gt/gte wherever possible. Use meaning only for semantic text and visual only for actual appearance. For visual use source "" and expected as the rubric. Use JSON pointers for other sources. For Desktop files substitute the requested basename for NAME in /files/NAME/bytes, /files/NAME/size/0 (width), /files/NAME/size/1 (height), /files/NAME/duration_ms, /files/NAME/frames, /files/NAME/excerpt, /calendar/excerpt, /windows/0, /desktop/0/after/text or /desktop/0/after/fields/Label, /browser/open/text, /browser/reload/text. Use /archive for partial text only. Do not use unavailable data as proof. One MiB is 1048576 bytes.
Choose probes only where needed. For browser tasks involving user data, forms, logins, storage or a submission, use guest-tab with resource "current" (unique local app tab) or a specific local page URL. This reads the original tab and reloads it inside a VM snapshot. Its target is empty, or a single application key explicitly stated in the task. Use sessionStorage:KEY or localStorage:KEY to expose parsed JSON at /browser/open/sessionStorage/KEY and /browser/reload/sessionStorage/KEY or the corresponding localStorage paths. When no key is given, inspect visible text before and after reload. Never request secrets. For public server pages only, ego uses a fresh profile, resource a local URL explicitly in intent, target an optional navigation label. For rust-atspi, resource is Desktop/filename or exact window title and target is empty or Details, Properties, Refresh, View Details, Show Details. Do not invent window titles. At most one browser probe. No code.`

function validate(input: unknown, intent: string) {
  const p = schema.parse(input)
  if (p.intent !== intent) throw Error('Task intent mismatch')
  const browsers = p.probes.filter(b => b.backend !== 'rust-atspi')
  if (browsers.length > 1) throw Error('Ambiguous browser selection')
  if (
    browsers[0]?.backend === 'ego' &&
    /sessionStorage|localStorage|logged.in|signed.in|current session|cookie|submitted form|proposal submission/i.test(
      [intent, ...p.conditions.map(c => c.requirement + ' ' + c.source)].join(' '),
    )
  )
    throw Error('Session scope requires guest-tab')
  for (const c of p.conditions) {
    if (
      c.kind === 'visual'
        ? c.source !== ''
        : !/^\/(files|calendar|windows|browser|desktop|archive)(\/|$)/.test(c.source)
    )
      throw Error('Invalid evidence pointer')
    if (['lt', 'lte', 'gt', 'gte'].includes(c.kind) && !Number.isFinite(Number(c.expected)))
      throw Error('Invalid comparison')
    if (c.source.startsWith('/browser/') && !browsers.length) throw Error('Missing browser probe')
    if (c.source.startsWith('/desktop/') && !p.probes.some(b => b.backend === 'rust-atspi'))
      throw Error('Missing native probe')
  }
  return p
}

export function loadProgram(path: string, intent: string) {
  return validate(JSON.parse(readFileSync(path, 'utf8')), intent)
}

async function generate(
  intent: string,
  judge: ModelCall,
  previous?: TaskProgram,
  examples: Counterexample[] = [],
  lessons?: TaskProgram[],
) {
  const { $schema: _, ...jsonSchema } = z.toJSONSchema(logic, { target: 'draft-7' })
  const base = {
    version: 1,
    intent,
    revision: previous ? previous.revision + 1 : 0,
    parent: previous ? digest(previous) : null,
    counterexamples: examples.map(digest),
  }
  const answer = await ask<z.infer<typeof logic>>(
    judge,
    instruction +
      (lessons
        ? ' Transfer general checks from revisions for other tasks to this intent. Keep the previous probes and exact obligation names. Never copy foreign task values.'
        : previous
          ? examples.length
            ? ' Keep the exact requirement strings as obligation identifiers. Revise the previous logic to correct the supplied development errors without dropping obligations or special-casing individual examples.'
            : ' Independently critique and improve the previous logic using the intent alone. Keep the exact requirement strings and probes.'
          : ''),
    previous ? { intent, previous, examples, ...(lessons && { lessons }) } : { intent },
    jsonSchema,
    a => {
      validate({ ...a, ...base }, intent)
    },
  )
  return validate({ ...answer, ...base }, intent)
}

export async function selfRefine(previous: TaskProgram, judge: ModelCall, lessons?: TaskProgram[]) {
  if (lessons?.some(p => p.intent === previous.intent)) throw Error('Transfer task overlap')
  const next = await generate(previous.intent, judge, previous, [], lessons)
  if (digest(next.probes) !== digest(previous.probes)) throw Error('New probes require recapture')
  if (previous.conditions.some(c => !next.conditions.some(d => d.requirement === c.requirement)))
    throw Error('Dropped obligation')
  return next
}

export async function taskProgram(intent: string, judge: ModelCall, path?: string) {
  if (path && existsSync(path)) return loadProgram(path, intent)
  const compiled = await generate(intent, judge)
  if (path) writeFileSync(path, JSON.stringify(compiled, null, 2), { flag: 'wx' })
  return compiled
}

export function taskFacts(text: string, interactions: ActiveEvidence[], partial = false): TaskFacts {
  if (partial) return { archive: text }
  const { files, windows } = JSON.parse(text)
  if (!Array.isArray(files) || !Array.isArray(windows)) throw Error('Invalid state observation')
  const byName: TaskFacts = Object.create(null)
  const facts: TaskFacts = {
    files: byName,
    windows,
    desktop: interactions.filter(p => p.backend === 'rust-atspi').map(p => p.observations),
  }
  for (const file of files) {
    if (file.path.startsWith('Desktop/')) byName[file.path.slice(8)] = file
    else if (file.path.endsWith('/calendar.ics')) facts.calendar = file
  }
  const web = interactions.find(p => p.backend !== 'rust-atspi')?.observations as
    | { frames: Array<{ phase: string }> }
    | undefined
  if (web) facts.browser = Object.fromEntries(web.frames.map(f => [f.phase, f]))
  return facts
}

function resolve(facts: TaskFacts, path: string): unknown {
  let current: unknown = facts
  for (const raw of path.slice(1).split('/')) {
    const key = raw.replaceAll('~1', '/').replaceAll('~0', '~')
    if (!current || typeof current !== 'object' || !Object.hasOwn(current, key)) return undefined
    current = (current as TaskFacts)[key]
  }
  return current
}

export async function runConditions(
  program: TaskProgram,
  facts: TaskFacts,
  observation: Observation,
  judge?: ModelCall,
) {
  const results: EvaluatedCheck[] = []
  for (const { kind, expected, source, requirement } of program.conditions) {
    const raw = resolve(facts, source)
    const actual = typeof raw === 'string' ? raw : JSON.stringify(raw)
    const numeric = ['lt', 'lte', 'gt', 'gte'].includes(kind)
    const check: PlanCheck = {
      kind: numeric ? 'invariant' : (kind as PlanCheck['kind']),
      target: source,
      expected,
      basis: requirement,
      ...(numeric && {
        invariant: {
          pattern: 'consistency' as const,
          relation: kind as 'lt' | 'lte' | 'gt' | 'gte',
          right: { literal: Number(expected) },
          tolerance: 0,
        },
      }),
    }
    if (
      (kind === 'visual' && !observation.screenshots?.after) ||
      (kind !== 'visual' && (raw == null || actual === undefined)) ||
      (numeric && (!['number', 'string'].includes(typeof raw) || !actual.trim() || !Number.isFinite(Number(actual))))
    ) {
      results.push({
        ...check,
        status: 'REVIEW',
        actual: null,
        quote: 'Required evidence unavailable: ' + (source || 'screenshot'),
      })
      continue
    }
    const result = await evaluate(
      check,
      kind === 'visual'
        ? observation
        : {
            intent: program.intent,
            before: '',
            after: actual,
            fields: { [source]: actual },
            ...(kind === 'meaning' && { guestEvidence: actual }),
          },
      judge,
    )
    if (kind !== 'meaning' && kind !== 'visual') result.quote = source + ' = ' + actual.slice(0, 500)
    results.push(result)
  }
  return results
}

export interface Counterexample {
  split: 'dev'
  facts: TaskFacts
  ground_truth: 'PASS' | 'FAIL' | Record<string, 'PASS' | 'FAIL'>
}

// Replay labeled obligations, including previously correct controls. No holdout data is accepted.
export async function reviseProgram(previous: TaskProgram, examples: Counterexample[], judge: ModelCall) {
  examples = z
    .array(
      z.strictObject({
        split: z.literal('dev'),
        facts: z.record(z.string(), z.unknown()),
        ground_truth: z.union([z.enum(['PASS', 'FAIL']), z.record(z.string(), z.enum(['PASS', 'FAIL']))]),
      }),
    )
    .parse(examples)
  if (!examples.length || examples.some(e => e.split !== 'dev' || !Object.keys(e.ground_truth).length))
    throw Error('Benchmark ground truth required for development cases')
  const score = async (p: TaskProgram) => {
    const errors: string[] = []
    for (const [i, e] of examples.entries()) {
      const results = await runConditions(p, e.facts, { intent: p.intent, before: '', after: '', fields: {} })
      const targets =
        typeof e.ground_truth === 'string' ? ([[null, e.ground_truth]] as const) : Object.entries(e.ground_truth)
      for (const [requirement, label] of targets) {
        const matches = requirement === null ? results : results.filter(c => c.basis === requirement)
        const actual = matches.some(c => c.status === 'FAIL')
          ? 'FAIL'
          : matches.length && matches.every(c => c.status === 'PASS')
            ? 'PASS'
            : 'UNKNOWN'
        if (actual !== label) errors.push(requirement === null ? String(i) : i + ':' + requirement)
      }
    }
    return errors
  }
  if (
    examples.some(
      e =>
        typeof e.ground_truth !== 'string' &&
        Object.keys(e.ground_truth).some(name => !previous.conditions.some(c => c.requirement === name)),
    )
  )
    throw Error('Unknown obligation')
  const before = await score(previous)
  if (!before.length) throw Error('No development error to correct')
  const candidate = await generate(previous.intent, judge, previous, examples)
  if (previous.conditions.some(c => !candidate.conditions.some(d => d.requirement === c.requirement)))
    throw Error('Dropped obligation')
  if (digest(candidate.probes) !== digest(previous.probes))
    throw Error('New probes require recapture on restored development states')
  const after = await score(candidate)
  if (after.length >= before.length || after.some(id => !before.includes(id)))
    throw Error('No improvement or development regression')
  return { candidate, before, after }
}
