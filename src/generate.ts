import { appendFileSync, mkdirSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { generate } from './agent.ts'
import { createAuditLog, redactValue } from './audit.ts'
import { modelClient } from './model.ts'
import { savePlan } from './plans.ts'
import type { ExecutionContext, VerificationPlan } from './schemas.ts'
import { normalizeExecutionContext } from './schemas.ts'
import { repository } from './source.ts'

export interface GenerateCliOptions {
  repo?: string
  out?: string
  intent?: string
  executionContext?: ExecutionContext
  constraints?: string[]
  model?: string
  provider?: string
  endpoint?: string
  reasoning?: string
  retries?: number
  retryWindowMs?: number
  maxOutputRetries?: number
  quiet?: boolean
}

export async function runGenerate(opts: GenerateCliOptions): Promise<VerificationPlan> {
  if (!opts.repo || !opts.out || !opts.intent?.trim()) {
    throw Error('Provide --repo DIR --intent TEXT --out NEW_DIR --model MODEL')
  }
  const repo = repository(opts.repo)
  mkdirSync(opts.out, { recursive: true })
  const audit = createAuditLog(join(opts.out, 'audit.jsonl'))
  const call = modelClient({
    ...opts,
    onAudit: event => audit.record(event),
  })
  const executionContext = normalizeExecutionContext({
    ...opts.executionContext,
    ...(opts.constraints?.length
      ? { constraints: [...(opts.executionContext?.constraints ?? []), ...opts.constraints] }
      : {}),
  })
  function record(event: string, data: unknown) {
    const safeData = redactValue(data)
    const line = JSON.stringify({ event, data: safeData })
    if (!opts.quiet) console.log(line)
    appendFileSync(join(opts.out!, 'events.jsonl'), line + '\n')
    audit.record({ phase: 'generate', kind: event, data: safeData })
  }
  record('start', {
    provider: opts.provider ?? 'ollama',
    model: opts.model,
    revision: repo.revision,
    files: repo.count,
    ...(executionContext ? { executionContext } : {}),
  })
  try {
    const plan = await generate({ intent: opts.intent, executionContext, repo, call, record })
    savePlan(opts.out, plan)
    return plan
  } catch (error) {
    record('blocked', error instanceof Error ? error.message : String(error))
    throw error
  }
}

if (process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url) {
  const { values: opts } = parseArgs({
    options: {
      repo: { type: 'string' },
      out: { type: 'string' },
      intent: { type: 'string' },
      model: { type: 'string' },
      provider: { type: 'string' },
      endpoint: { type: 'string' },
      reasoning: { type: 'string' },
      'env-constraint': { type: 'string', multiple: true },
    },
  })
  try {
    await runGenerate({
      repo: opts.repo,
      out: opts.out,
      intent: opts.intent,
      model: opts.model,
      provider: opts.provider,
      endpoint: opts.endpoint,
      reasoning: opts.reasoning,
      constraints: opts['env-constraint'],
    })
  } catch {
    process.exitCode = 1
  }
}
