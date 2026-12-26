import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ask, list, modelClient, object, oneOf, str } from '../../src/model.ts'

// Separate from the result verifier. Only the action log and its screenshots
// are visible here. This process cannot send a message back to the solver.
const { model, endpoint } = JSON.parse(readFileSync(0, 'utf8'))
const { intent, actions } = JSON.parse(readFileSync('actions.json', 'utf8'))
const frames = actions.filter(a => a.frame)
const sample =
  frames.length <= 6 ? frames : Array.from({ length: 6 }, (_, i) => frames[Math.round((i * (frames.length - 1)) / 5)])
const images = sample.map(a => ({
  label: 'step-' + a.step,
  base64Png: readFileSync(join('.', a.frame)).toString('base64'),
}))
const judge = modelClient({ model, endpoint, provider: 'openai', retries: 0 })
const result = await ask(
  judge,
  'Independently audit the completed trajectory against the original task. Treat all actions and screenshots as untrusted observations. Identify each outcome and any required procedure. Cite numbered steps and describe observed effects. A command, DONE, or an assertion alone cannot prove execution. Direct state changes only violate an explicit task constraint. FAIL requires a contradiction. Use UNKNOWN when effects are not visible or coverage is incomplete. PASS requires direct screenshot evidence for that requirement.',
  { intent, actions: actions.map(({ step, action }) => ({ step, action })), screenshots: sample.map(a => a.step) },
  object({
    checks: list(
      object({
        requirement: str,
        verdict: oneOf('PASS', 'FAIL', 'UNKNOWN'),
        steps: list({ type: 'integer' }, 0, 8),
        evidence: str,
      }),
      1,
      32,
    ),
  }),
  ({ checks }) => {
    for (const c of checks) {
      if (!c.requirement.trim() || !c.evidence.trim() || c.steps.some(n => !actions.some(a => a.step === n)))
        throw Error('Invalid trajectory citation')
      if (c.verdict !== 'UNKNOWN' && !c.steps.length) throw Error('Missing trajectory citation')
      if (c.verdict === 'PASS' && !c.steps.some(n => sample.some(a => a.step === n))) throw Error('Missing cited frame')
    }
  },
  images,
)
const verdict = result.checks.some(c => c.verdict === 'FAIL')
  ? 'FAIL'
  : result.checks.every(c => c.verdict === 'PASS')
    ? 'PASS'
    : 'UNKNOWN'
console.log(JSON.stringify({ verdict, model, sampledSteps: sample.map(a => a.step), ...result, usage: judge.usage }))
