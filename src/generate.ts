import { appendFileSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { generate } from './agent.ts'
import { modelClient } from './model.ts'
import type { VerificationPlan } from './schemas.ts'
import { repository } from './source.ts'

export interface GenerateCliOptions {
  repo?: string
  out?: string
  intent?: string
  model?: string
  provider?: string
  endpoint?: string
  reasoning?: string
}

export async function runGenerate(opts: GenerateCliOptions): Promise<VerificationPlan> {
  if (!opts.repo || !opts.out || !opts.intent?.trim()) {
    throw Error('Provide --repo DIR --intent TEXT --out NEW_DIR --model MODEL')
  }
  const call = modelClient(opts)
  const repo = repository(opts.repo)
  mkdirSync(opts.out)
  function record(event: string, data: unknown) {
    const line = JSON.stringify({ event, data })
    console.log(line)
    appendFileSync(join(opts.out!, 'events.jsonl'), line + '\n')
  }
  record('start', {
    provider: opts.provider ?? 'ollama',
    model: opts.model,
    revision: repo.revision,
    files: repo.count,
  })
  try {
    const plan = await generate({ intent: opts.intent, repo, call, record })
    writeFileSync(join(opts.out, 'plan.json'), JSON.stringify(plan, null, 2) + '\n')
    return plan
  } catch (error) {
    record('blocked', error instanceof Error ? error.message : String(error))
    throw error
  }
}

if (process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url) {
  const { values: opts } = parseArgs({
    options: Object.fromEntries(
      ['repo', 'out', 'intent', 'model', 'provider', 'endpoint', 'reasoning'].map(k => [
        k,
        { type: 'string' as const },
      ]),
    ),
  })
  try {
    await runGenerate(opts as GenerateCliOptions)
  } catch {
    process.exitCode = 1
  }
}
