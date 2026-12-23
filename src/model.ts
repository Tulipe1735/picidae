import { setTimeout as delay } from 'node:timers/promises'
import type { AuditEvent } from './audit.ts'
import { createAjv } from './schemas.ts'

const ajv = createAjv({ allErrors: true })

const TRANSIENT_HTTP_STATUS = new Set([408, 409, 425, 429, 500, 502, 503, 504, 529])
const EFFORT_LEVELS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'] as const
type EffortLevel = (typeof EFFORT_LEVELS)[number]

export type JsonSchema = Record<string, unknown>

export const str = { type: 'string' } as const
export const oneOf = <const T extends readonly string[]>(...values: T) => ({
  type: 'string',
  enum: values,
})
export const list = (items: JsonSchema, minItems = 1, maxItems = 8) => ({
  type: 'array',
  items,
  minItems,
  maxItems,
})
export const object = (properties: Record<string, JsonSchema>) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
})

export type ModelProvider = 'ollama' | 'chatml' | 'openai'

export interface ModelUsage {
  calls: number
  requests: number
  retries: number
  truncationRecoveries: number
  inputTokens: number
  outputTokens: number
  elapsedMs: number
}

export interface ModelClientOptions {
  model?: string
  provider?: string
  endpoint?: string
  reasoning?: string
  numCtx?: number
  numPredict?: number
  timeoutMs?: number
  retries?: number
  retryWindowMs?: number
  baseDelayMs?: number
  authRetryDelayMs?: number
  maxOutputRetries?: number
  structuredOutputs?: 'json_object' | 'json_schema'
  onUsage?: (entry: { inputTokens: number; outputTokens: number; elapsedMs: number }) => void
  onAudit?: (event: Omit<AuditEvent, 'seq' | 'at'>) => void
}

export interface ModelImage {
  label: string
  base64Png: string
}

export interface ModelCall {
  (system: string, data: unknown, schema: JsonSchema, images?: ModelImage[]): Promise<string | undefined>
  usage?: ModelUsage
}

function positiveInt(value: unknown, fallback: number): number {
  const n = Number(value)
  return Number.isInteger(n) && n > 0 ? n : fallback
}

function nonNegativeInt(value: unknown, fallback: number): number {
  const n = Number(value)
  return Number.isInteger(n) && n >= 0 ? n : fallback
}

function stepDownEffort(effort: EffortLevel | undefined): EffortLevel | undefined {
  if (!effort) return undefined
  const idx = EFFORT_LEVELS.indexOf(effort)
  if (idx <= 2) return effort
  return EFFORT_LEVELS[idx - 1]
}

function parseRetryAfterMs(header: string | null): number | null {
  if (!header) return null
  const secs = Number(header.trim())
  if (Number.isFinite(secs) && secs >= 0) return Math.round(secs * 1000)
  return null
}

function computeBackoffMs(
  attempt: number,
  baseDelayMs: number,
  retryAfterMs: number | null,
  remainingMs: number,
): number {
  if (retryAfterMs !== null) return Math.min(retryAfterMs, remainingMs)
  const exp = baseDelayMs * 2 ** Math.max(0, attempt - 1)
  const jitter = Math.round(exp * (0.5 + Math.random() * 0.5))
  return Math.min(jitter, remainingMs)
}

function isRetryableNetworkError(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  if (error.name === 'TimeoutError' || error.name === 'AbortError') return true
  if (error.name === 'TypeError' && /fetch|network|socket|connect|reset|closed/i.test(error.message)) return true
  const code = (error as { cause?: { code?: string }; code?: string }).cause?.code ?? (error as { code?: string }).code
  if (
    typeof code === 'string' &&
    [
      'ECONNRESET',
      'ECONNREFUSED',
      'ETIMEDOUT',
      'EPIPE',
      'EAI_AGAIN',
      'UND_ERR_CONNECT_TIMEOUT',
      'UND_ERR_SOCKET',
    ].includes(code)
  ) {
    return true
  }
  return false
}

export function modelClient({
  model,
  provider = 'ollama',
  endpoint,
  reasoning,
  numCtx,
  numPredict,
  timeoutMs,
  retries,
  retryWindowMs,
  baseDelayMs = 500,
  authRetryDelayMs = 15000,
  maxOutputRetries = 2,
  structuredOutputs,
  onUsage,
  onAudit,
}: ModelClientOptions): ModelCall {
  if (!model || !['ollama', 'chatml', 'openai'].includes(provider)) {
    throw Error('Specify --model and a supported provider')
  }
  const effort = (reasoning === 'mid' ? 'medium' : reasoning) as EffortLevel | undefined
  if (effort && !EFFORT_LEVELS.includes(effort)) {
    throw Error('Unsupported --reasoning level: ' + reasoning)
  }
  const local = provider !== 'openai'
  const base = new URL(endpoint || (local ? 'http://127.0.0.1:11434' : 'http://127.0.0.1:3425/v1'))
  if (
    base.protocol !== 'https:' &&
    !(base.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname))
  ) {
    throw Error('Use HTTPS or a loopback endpoint')
  }
  const url =
    base.href.replace(/\/$/, '') +
    (local ? (provider === 'chatml' ? '/api/generate' : '/api/chat') : '/chat/completions')
  const ctxLimit = positiveInt(numCtx ?? process.env.PICIDAE_NUM_CTX, 10240)
  const predictLimit = positiveInt(numPredict ?? process.env.PICIDAE_NUM_PREDICT, 1800)
  const requestTimeout = positiveInt(timeoutMs ?? process.env.PICIDAE_MODEL_TIMEOUT_MS, 180000)
  const maxRetries = nonNegativeInt(retries ?? process.env.PICIDAE_MODEL_RETRIES, 4)
  const retryWindow = positiveInt(retryWindowMs ?? process.env.PICIDAE_MODEL_RETRY_MS, 120000)
  const outputRecoveryLimit = nonNegativeInt(maxOutputRetries, 2)
  const schemaMode = structuredOutputs ?? (process.env.PICIDAE_STRICT_SCHEMA === '1' ? 'json_schema' : 'json_object')
  const usage: ModelUsage = {
    calls: 0,
    requests: 0,
    retries: 0,
    truncationRecoveries: 0,
    inputTokens: 0,
    outputTokens: 0,
    elapsedMs: 0,
  }

  function buildBody(
    system: string,
    data: unknown,
    schema: JsonSchema,
    currentEffort: EffortLevel | undefined,
    images?: ModelImage[],
  ) {
    const user = JSON.stringify(data)
    const promptSystem = system + '\nReturn only JSON conforming to this schema: ' + JSON.stringify(schema)
    const hasImages = Boolean(images?.length)
    const messages = [
      { role: 'system', content: promptSystem },
      {
        role: 'user',
        content: hasImages
          ? local
            ? user
            : [
                { type: 'text', text: user },
                ...images!.flatMap(img => [
                  { type: 'text', text: `[Image: ${img.label}]` },
                  { type: 'image_url', image_url: { url: 'data:image/png;base64,' + img.base64Png } },
                ]),
              ]
          : user,
        ...(hasImages && local ? { images: images!.map(img => img.base64Png) } : {}),
      },
    ]
    const body: Record<string, unknown> = { model, stream: false }
    if (local) {
      Object.assign(body, {
        format: schema,
        options: { num_ctx: ctxLimit, num_predict: predictLimit, temperature: 0 },
      })
      if (provider === 'chatml') {
        // For local ChatML models whose default reasoning template consumes the output budget.
        body.raw = true
        body.prompt =
          messages
            .map(m => '<|im_start|>' + m.role + '\n' + String(m.content).replaceAll('<|', '< |') + '<|im_end|>\n')
            .join('') + '<|im_start|>assistant\n<think>\n\n</think>\n\n'
        if (hasImages) body.images = images!.map(img => img.base64Png)
      } else {
        Object.assign(body, { messages, think: false })
      }
    } else {
      if (numPredict !== undefined) body.max_completion_tokens = predictLimit
      body.messages = messages
      body.response_format =
        schemaMode === 'json_schema'
          ? { type: 'json_schema', json_schema: { name: 'response', strict: true, schema } }
          : { type: 'json_object' }
      if (currentEffort) body.reasoning_effort = currentEffort
    }
    return body
  }

  const call: ModelCall = async function call(
    system: string,
    data: unknown,
    schema: JsonSchema,
    images?: ModelImage[],
  ) {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (!local && process.env.AGENT_API_KEY) headers.Authorization = 'Bearer ' + process.env.AGENT_API_KEY

    let currentSystem = system
    let currentEffort = effort

    for (let truncationAttempt = 0; truncationAttempt <= outputRecoveryLimit; truncationAttempt++) {
      const logicalStart = performance.now()
      let transientAttempts = 0
      let authRetries = 0
      let contentFilterRetries = 0

      while (true) {
        const body = buildBody(currentSystem, data, schema, currentEffort, images)
        const started = performance.now()
        usage.requests++
        onAudit?.({
          phase: 'model',
          kind: 'request',
          data: {
            provider,
            model,
            endpoint: url,
            effort: currentEffort ?? null,
            attempt: transientAttempts + 1,
            truncationAttempt,
          },
        })

        let response: Response
        try {
          response = await fetch(url, {
            method: 'POST',
            body: JSON.stringify(body),
            headers,
            redirect: 'error',
            signal: AbortSignal.timeout(requestTimeout),
          })
        } catch (error) {
          const elapsedMs = Math.round(performance.now() - started)
          usage.elapsedMs += elapsedMs
          const remainingMs = retryWindow - (performance.now() - logicalStart)
          onAudit?.({
            phase: 'model',
            kind: 'model_error',
            data: { error: error instanceof Error ? error.message : String(error), elapsedMs },
          })
          if (isRetryableNetworkError(error) && transientAttempts < maxRetries && remainingMs > 0) {
            transientAttempts++
            usage.retries++
            const waitMs = computeBackoffMs(transientAttempts, baseDelayMs, null, remainingMs)
            onAudit?.({ phase: 'model', kind: 'model_retry', data: { reason: 'network_or_timeout', waitMs } })
            if (waitMs > 0) await delay(waitMs)
            continue
          }
          throw error
        }

        if (!response.ok) {
          const elapsedMs = Math.round(performance.now() - started)
          usage.elapsedMs += elapsedMs
          const status = response.status
          const remainingMs = retryWindow - (performance.now() - logicalStart)
          onAudit?.({ phase: 'model', kind: 'model_error', data: { status, elapsedMs } })
          const canRetryAuth = status === 401 && authRetries < 2 && transientAttempts < maxRetries && remainingMs > 0
          const canRetryTransient =
            TRANSIENT_HTTP_STATUS.has(status) && transientAttempts < maxRetries && remainingMs > 0
          if (canRetryAuth || canRetryTransient) {
            transientAttempts++
            usage.retries++
            let waitMs: number
            if (canRetryAuth) {
              authRetries++
              waitMs = Math.min(authRetryDelayMs, remainingMs)
            } else {
              const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'))
              waitMs = computeBackoffMs(transientAttempts, baseDelayMs, retryAfterMs, remainingMs)
            }
            onAudit?.({ phase: 'model', kind: 'model_retry', data: { status, waitMs } })
            if (waitMs > 0) await delay(waitMs)
            continue
          }
          throw Error('Model HTTP ' + status)
        }

        const result = (await response.json()) as Record<string, any>
        const elapsedMs = Math.round(performance.now() - started)
        const inputTokens = Number(
          result.prompt_eval_count ?? result.usage?.prompt_tokens ?? result.usage?.input_tokens ?? 0,
        )
        const outputTokens = Number(
          result.eval_count ?? result.usage?.completion_tokens ?? result.usage?.output_tokens ?? 0,
        )
        const safeIn = Number.isFinite(inputTokens) ? inputTokens : 0
        const safeOut = Number.isFinite(outputTokens) ? outputTokens : 0
        usage.inputTokens += safeIn
        usage.outputTokens += safeOut
        usage.elapsedMs += elapsedMs
        onUsage?.({ inputTokens: safeIn, outputTokens: safeOut, elapsedMs })

        const finishReason: string | undefined = local ? result.done_reason : result.choices?.[0]?.finish_reason

        if (finishReason === 'content_filter') {
          const remainingMs = retryWindow - (performance.now() - logicalStart)
          onAudit?.({
            phase: 'model',
            kind: 'model_error',
            data: { finishReason, inputTokens: safeIn, outputTokens: safeOut, elapsedMs },
          })
          if (contentFilterRetries < 2 && transientAttempts < maxRetries && remainingMs > 0) {
            contentFilterRetries++
            transientAttempts++
            usage.retries++
            onAudit?.({ phase: 'model', kind: 'model_retry', data: { reason: 'content_filter', waitMs: 0 } })
            continue
          }
          throw Error('Model response blocked by content_filter')
        }

        if (finishReason === 'length') {
          onAudit?.({
            phase: 'model',
            kind: 'output_truncated',
            data: { effort: currentEffort ?? null, truncationAttempt, outputTokens: safeOut },
          })
          if (truncationAttempt < outputRecoveryLimit) {
            usage.truncationRecoveries++
            currentEffort = stepDownEffort(currentEffort)
            currentSystem =
              system +
              '\nYour previous response was truncated by the output token limit. Return a concise, complete, valid JSON object.'
            break
          }
          throw Error('Model output truncated by token limit')
        }

        usage.calls++
        onAudit?.({
          phase: 'model',
          kind: 'response',
          data: { finishReason: finishReason ?? 'stop', inputTokens: safeIn, outputTokens: safeOut, elapsedMs },
        })
        return local ? (result.response ?? result.message?.content) : result.choices?.[0]?.message?.content
      }
    }
    throw Error('Model output truncated by token limit')
  }
  call.usage = usage
  return call
}

// Retry only invalid decisions. Runtime test outcomes are never fed back as proposed answers.
export async function ask<T = any>(
  call: ModelCall,
  system: string,
  data: Record<string, unknown>,
  schema: JsonSchema,
  verify: (answer: T) => void = () => {},
  images?: ModelImage[],
): Promise<T> {
  const valid = ajv.compile(schema)
  let correction: string | undefined
  for (let i = 0; i < 3; i++) {
    const text = await call(system, { ...data, correction }, schema, images)
    try {
      const cleaned = String(text ?? '')
        .trim()
        .replace(/^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i, '$1')
        .trim()
      const answer = JSON.parse(cleaned) as T
      if (!valid(answer)) throw Error(ajv.errorsText(valid.errors))
      verify(answer)
      return answer
    } catch (error) {
      correction = (error instanceof Error ? error.message : String(error)).slice(0, 400)
    }
  }
  throw Error('No valid agent decision: ' + correction)
}
