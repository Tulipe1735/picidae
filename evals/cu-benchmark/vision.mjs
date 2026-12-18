import { object, oneOf, str } from '../../src/model.ts'
import Ajv from 'ajv'
const coord = { type: 'integer', minimum: 0, maximum: 999 }
const point = object({ x: coord, y: coord })
const next = object({ action: oneOf('click', 'fill', 'PASS', 'FAIL'), x: coord, y: coord, value: str, reason: str })
const schema = { locate: point, agent: next }
const ajv = new Ajv()
const prompts = {
  locate: 'Locate the center of the requested control in this screenshot. For fill use the input box. Return x,y.',
  agent:
    'Test the requested interaction on the desktop. Use the current screenshot and your own prior actions. Choose one next action. fill replaces the input at x,y, value is the text. click once at x,y. When finished judge PASS or FAIL based on the actual visible result. Give a short reason quoting visible status for verdicts. Use empty value unless filling, 0,0 for verdicts.',
}
export async function vision(provider, mode, data, png, calls, signal) {
  const local = provider === 'qwen'
  const model = local ? 'qwen3-vl:8b' : 'codex/gpt-6.1-terra'
  const instructions = prompts[mode] + ' Coordinates are normalized to 0-999, origin top left. Return JSON only.'
  const image = png.toString('base64')
  const text = JSON.stringify(data)
  const url = local ? 'http://127.0.0.1:11434/api/generate' : 'http://127.0.0.1:3425/v1/responses'
  const body = local
    ? {
        model,
        stream: false,
        raw: true,
        images: [image],
        format: schema[mode],
        prompt:
          '<|im_start|>system\n' +
          instructions +
          '\n' +
          JSON.stringify(schema[mode]) +
          '<|im_end|>\n<|im_start|>user\n[img-0]' +
          text +
          '<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n',
        options: {
          temperature: 0, num_ctx: 2048, num_predict: 160,
          ...(process.env.CU_NUM_BATCH ? { num_batch: Number(process.env.CU_NUM_BATCH) } : {}),
        },
        keep_alive: '30m',
      }
    : {
        model,
        store: false,
        instructions,
        reasoning: { effort: 'low' },
        input: [
          {
            role: 'user',
            content: [
              { type: 'input_text', text },
              { type: 'input_image', image_url: 'data:image/png;base64,' + image, detail: 'original' },
            ],
          },
        ],
        text: { format: { type: 'json_schema', name: mode, strict: true, schema: schema[mode] } },
      }
  const call = { mode, model, data }
  calls.push(call)
  const start = performance.now()
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.any([AbortSignal.timeout(90000), signal].filter(Boolean)),
    })
    if (!response.ok) throw Error('model HTTP ' + response.status)
    const r = await response.json()
    call.input = r.prompt_eval_count ?? r.usage?.input_tokens
    call.output = r.eval_count ?? r.usage?.output_tokens
    call.served = r.model
    const raw = local ? r.response : r.output.find(o => o.type === 'message')?.content[0]?.text
    if (!raw) throw Error('Empty model output ' + r.done_reason)
    call.answer = JSON.parse(raw)
    if (!ajv.validate(schema[mode], call.answer)) throw Error(ajv.errorsText())
    return call.answer
  } finally {
    call.ms = Math.round(performance.now() - start)
  }
}
