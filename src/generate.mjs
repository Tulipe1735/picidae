import { mkdirSync, writeFileSync, appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { modelClient } from './model.mjs'
import { repository } from './source.mjs'
import { generate } from './agent.mjs'

const { values: opts } = parseArgs({ options: Object.fromEntries(
  ['repo', 'out', 'intent', 'model', 'provider', 'endpoint', 'reasoning'].map(k => [k, { type: 'string' }])
) })
if (!opts.repo || !opts.out || !opts.intent?.trim()) throw Error('Provide --repo DIR --intent TEXT --out NEW_DIR --model MODEL')
const call = modelClient(opts)
const repo = repository(opts.repo)
mkdirSync(opts.out)
function record(event, data) {
  const line = JSON.stringify({ event, data })
  console.log(line)
  appendFileSync(join(opts.out, 'events.jsonl'), line + '\n')
}
record('start', { provider: opts.provider ?? 'ollama', model: opts.model, revision: repo.revision, files: repo.count })
try {
  const plan = await generate({ intent: opts.intent, repo, call, record })
  writeFileSync(join(opts.out, 'plan.json'), JSON.stringify(plan, null, 2) + '\n')
} catch (error) {
  record('blocked', error.message)
  process.exitCode = 1
}
