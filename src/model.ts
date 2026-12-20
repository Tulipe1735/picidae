import { createAjv } from './schemas.ts'

const ajv = createAjv({ allErrors: true })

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
  structuredOutputs?: 'json_object' | 'json_schema'
  onUsage?: (entry: { inputTokens: number; outputTokens: number; elapsedMs: number }) => void
}

export interface ModelCall {
  (system: string, data: unknown, schema: JsonSchema): Promise<string | undefined>
  usage?: ModelUsage
}

function positiveInt(value: unknown, fallback: number): number {
  const n = Number(value)
  return Number.isInteger(n) && n > 0 ? n : fallback
}

export function modelClient({
  model,
  provider = 'ollama',
  endpoint,
  reasoning,
  numCtx,
  numPredict,
  timeoutMs,
  structuredOutputs,
  onUsage,
}: ModelClientOptions): ModelCall {
  if (!model || !['ollama', 'chatml', 'openai'].includes(provider)) {
    throw Error('Specify --model and a supported provider')
  }
  const effort = reasoning === 'mid' ? 'medium' : reasoning
  if (effort && !['none', 'minimal', 'low', 'medium', 'high', 'xhigh'].includes(effort)) {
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
  const schemaMode = structuredOutputs ?? (process.env.PICIDAE_STRICT_SCHEMA === '1' ? 'json_schema' : 'json_object')
  const usage: ModelUsage = { calls: 0, inputTokens: 0, outputTokens: 0, elapsedMs: 0 }

  const call: ModelCall = async function call(system: string, data: unknown, schema: JsonSchema) {
    const user = JSON.stringify(data)
    const promptSystem = system + '\nReturn only JSON conforming to this schema: ' + JSON.stringify(schema)
    const messages = [
      { role: 'system', content: promptSystem },
      { role: 'user', content: user },
    ]
    const body: Record<string, unknown> = { model, stream: false }
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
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
            .map(m => '<|im_start|>' + m.role + '\n' + m.content.replaceAll('<|', '< |') + '<|im_end|>\n')
            .join('') + '<|im_start|>assistant\n<think>\n\n</think>\n\n'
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
      if (effort) body.reasoning_effort = effort
      if (process.env.AGENT_API_KEY) headers.Authorization = 'Bearer ' + process.env.AGENT_API_KEY
    }
    const started = performance.now()
    const response = await fetch(url, {
      method: 'POST',
      body: JSON.stringify(body),
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(requestTimeout),
    })
    if (!response.ok) throw Error('Model HTTP ' + response.status)
    const result = (await response.json()) as Record<string, any>
    const elapsedMs = Math.round(performance.now() - started)
    const inputTokens = Number(
      result.prompt_eval_count ?? result.usage?.prompt_tokens ?? result.usage?.input_tokens ?? 0,
    )
    const outputTokens = Number(
      result.eval_count ?? result.usage?.completion_tokens ?? result.usage?.output_tokens ?? 0,
    )
    usage.calls++
    usage.inputTokens += Number.isFinite(inputTokens) ? inputTokens : 0
    usage.outputTokens += Number.isFinite(outputTokens) ? outputTokens : 0
    usage.elapsedMs += elapsedMs
    onUsage?.({ inputTokens, outputTokens, elapsedMs })
    return local ? (result.response ?? result.message?.content) : result.choices?.[0]?.message?.content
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
): Promise<T> {
  const valid = ajv.compile(schema)
  let correction: string | undefined
  for (let i = 0; i < 3; i++) {
    const text = await call(system, { ...data, correction }, schema)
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
