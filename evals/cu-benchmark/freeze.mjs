import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { generate } from '../../src/agent.ts'
import { modelClient } from '../../src/model.ts'
import { sha } from '../../src/source.ts'
import intents from './intents.json' with { type: 'json' }
import controls from './controls.json' with { type: 'json' }

const model = 'codex/gpt-6.1-terra'
const queue = Object.entries(intents)
async function worker() {
  while (queue.length) {
    const [id, intent] = queue.shift()
    const file = new URL('./plans/' + id + '.json', import.meta.url)
    if (existsSync(file)) {
      if (JSON.parse(readFileSync(file)).plan.intent !== intent) throw Error('Stale plan ' + id)
      continue
    }
    const call = modelClient({ model, provider: 'openai', reasoning: 'low', structuredOutputs: 'json_schema' })
    const labels = controls[id] ?? controls[id[0]]
    const lines = [
      'path: /',
      ...labels.map(label => (label === 'Name' ? '<input aria-label="Name">' : '<button>' + label + '</button>')),
    ]
    const source = lines.join('\n')
    const repo = {
      revision: sha(source),
      snapshot: sha(source),
      search: () => [{ file: 'controls.json', hits: lines }],
      bindings: file => lines.map((text, i) => ({ file, line: i + 1, text })),
    }
    const events = []
    try {
      const plan = await generate({ intent, repo, call, record: (event, data) => events.push({ event, data }) })
      const [c] = plan.cases
      if (
        plan.cases.length !== 1 ||
        c.checks.length !== 1 ||
        c.checks[0].kind !== 'appears' ||
        c.checks[0].expected !== intent.split('"')[1] ||
        c.steps.length < 2 ||
        c.steps.some(s => !labels.includes(s.target) || !['fill', 'click'].includes(s.op))
      )
        throw Error(JSON.stringify(c))
      writeFileSync(
        file,
        JSON.stringify({ model, usage: call.usage, source, events, plan, hash: sha(JSON.stringify(plan)) }, null, 2) +
          '\n',
        { flag: 'wx' },
      )
      console.log(
        id,
        c.steps.map(s => s.target),
      )
    } catch (e) {
      console.error(id, e.message)
      process.exitCode = 1
    }
  }
}
await Promise.all(Array.from({ length: 3 }, worker))
