import Ajv from 'ajv'

const ajv = new Ajv({ allErrors: true })
export const str = { type: 'string' }
export const oneOf = (...values) => ({ type: 'string', enum: values })
export const list = (items, minItems = 1, maxItems = 8) => ({ type: 'array', items, minItems, maxItems })
export const object = properties => ({
  type: 'object', properties, required: Object.keys(properties), additionalProperties: false,
})

export function modelClient({ model, provider = 'ollama', endpoint, reasoning }) {
  if (!model || !['ollama', 'chatml', 'openai'].includes(provider)) throw Error('Specify --model and a supported provider')
  const effort = reasoning === 'mid' ? 'medium' : reasoning
  if (effort && !['none', 'minimal', 'low', 'medium', 'high', 'xhigh'].includes(effort)) {
    throw Error('Unsupported --reasoning level: ' + reasoning)
  }
  const local = provider !== 'openai'
  const base = new URL(endpoint || (local ? 'http://127.0.0.1:11434' : 'http://127.0.0.1:3425/v1'))
  if (base.protocol !== 'https:' && !(base.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname))) {
    throw Error('Use HTTPS or a loopback endpoint')
  }
  const url = base.href.replace(/\/$/, '') + (local ? provider === 'chatml' ? '/api/generate' : '/api/chat' : '/chat/completions')
  return async function call(system, data, schema) {
    const user = JSON.stringify(data)
    system += '\nReturn only JSON conforming to this schema: ' + JSON.stringify(schema)
    const messages = [{ role: 'system', content: system }, { role: 'user', content: user }]
    const body = { model, stream: false }
    const headers = { 'Content-Type': 'application/json' }
    if (local) {
      Object.assign(body, { format: schema, options: { num_ctx: 10240, num_predict: 1800, temperature: 0 } })
      if (provider === 'chatml') {
        // For local ChatML models whose default reasoning template consumes the output budget.
        body.raw = true
        body.prompt = messages.map(m => '<|im_start|>' + m.role + '\n' +
          m.content.replaceAll('<|', '< |') + '<|im_end|>\n').join('') + '<|im_start|>assistant\n<think>\n\n</think>\n\n'
      } else Object.assign(body, { messages, think: false })
    } else {
      body.messages = messages
      body.response_format = { type: 'json_object' }
      if (effort) body.reasoning_effort = effort
      if (process.env.AGENT_API_KEY) headers.Authorization = 'Bearer ' + process.env.AGENT_API_KEY
    }
    const response = await fetch(url, { method: 'POST', body: JSON.stringify(body), headers,
      redirect: 'error', signal: AbortSignal.timeout(180000) })
    if (!response.ok) throw Error('Model HTTP ' + response.status)
    const result = await response.json()
    return local ? result.response ?? result.message?.content : result.choices?.[0]?.message?.content
  }
}

// Retry only invalid decisions. Runtime test outcomes are never fed back as proposed answers.
export async function ask(call, system, data, schema, verify = () => {}) {
  const valid = ajv.compile(schema)
  let correction
  for (let i = 0; i < 3; i++) {
    const text = await call(system, { ...data, correction }, schema)
    try {
      const cleaned = String(text ?? '').trim().replace(/^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i, '$1').trim()
      const answer = JSON.parse(cleaned)
      if (!valid(answer)) throw Error(ajv.errorsText(valid.errors))
      verify(answer)
      return answer
    } catch (error) {
      correction = error.message.slice(0, 400)
    }
  }
  throw Error('No valid agent decision: ' + correction)
}
