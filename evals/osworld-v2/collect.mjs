import { readFileSync } from 'node:fs'
import { join, posix } from 'node:path'
import { z } from 'zod'
import { digest, obligationVerdict, runConditions } from '../../src/task-program.ts'

const read = (...parts) => JSON.parse(readFileSync(join(...parts), 'utf8'))
const selection = z.strictObject({
  task: z.string().regex(/^\d+$/),
  splits: z.record(z.string().regex(/^[a-f0-9]{32}$/), z.enum(['dev', 'holdout'])),
})
const review = z.object({
  reviewer: z.string().trim().min(1),
  evidence: z.string().trim().min(1),
  labels: z.record(z.string(), z.enum(['PASS', 'FAIL', 'UNKNOWN'])),
})

// Join only explicitly selected blind packets. Never infer an obligation label
// from the official score, the overall verdict or the trajectory judge.
export async function collectCases(program, root, manifest) {
  const { task, splits } = selection.parse(manifest)
  const mapping = read(root, 'audit-map.json')
  const examples = []
  const counts = { falseAccepts: 0, falseRejects: 0, controls: 0, unresolved: 0 }
  for (const [key, split] of Object.entries(splits)) {
    if (split !== 'dev') continue
    const [id, arm] = mapping[key] ?? []
    if (id !== task || !['B0_no_verifier', 'B1_coupled_self_verify', 'Picidae_patch_blind'].includes(arm))
      throw Error('Unknown audit packet ' + key)
    const base = join(root, task, arm)
    const result = read(base, 'result.json')
    const packet = read(root, 'blind-audit', key, 'intent.json')
    if (packet.attempt !== result.attempt || packet.intent !== result.intent) throw Error('Stale audit packet ' + key)
    const verifier = result.pregrade?.verifier
    if (
      result.intent.trim() !== program.intent ||
      verifier?.programHash !== digest(program) ||
      !verifier.dir ||
      !/^[a-f0-9]{32}$/.test(result.attempt)
    )
      throw Error('Final audit does not match program ' + key)
    const job = posix.basename(verifier.dir.replaceAll('\\', '/'))
    if (!/^job-[\w-]+$/.test(job)) throw Error('Invalid verifier job')
    const facts = read(base, result.attempt, 'final-audit', 'verifier', 'runs', 'mcp', job, 'facts.json')
    const audit = review.parse(read(root, 'blind-audit', key, 'audit.json'))
    const replay = await runConditions(program, facts, { intent: program.intent, before: '', after: '', fields: {} })
    const labels = Object.create(null)
    for (const [name, label] of Object.entries(audit.labels)) {
      if (!program.conditions.some(c => c.requirement === name)) throw Error('Unknown obligation ' + name)
      const actual = obligationVerdict(verifier.checks, name)
      if (
        label === 'UNKNOWN' ||
        actual === 'UNKNOWN' ||
        program.conditions.some(c => c.requirement === name && ['meaning', 'visual'].includes(c.kind))
      ) {
        counts.unresolved++
        continue
      }
      if (obligationVerdict(replay, name) !== actual) throw Error('Archived judgment cannot be reproduced ' + key)
      labels[name] = label
      if (label === actual) counts.controls++
      else if (actual === 'PASS') counts.falseAccepts++
      else counts.falseRejects++
    }
    if (Object.keys(labels).length) examples.push({ split: 'dev', facts, labels })
  }
  if (!examples.length) throw Error('No replayable independently labeled development cases')
  return { examples, counts }
}
