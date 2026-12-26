import { readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { modelClient } from '../../src/model.ts'
import { digest, loadProgram, reviseProgram, runConditions, taskProgram } from '../../src/task-program.ts'
import { collectCases } from './collect.mjs'

const [operation, input, data, output] = process.argv.slice(2)
const read = path => JSON.parse(readFileSync(path, 'utf8'))
function model() {
  return modelClient({ provider: 'openai', model: process.env.PICIDAE_MODEL, endpoint: process.env.PICIDAE_ENDPOINT })
}
function save(path, value) {
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' })
}
if (operation === 'compile') {
  const { intent } = read(input)
  save(data, await taskProgram(intent.trim(), model()))
} else {
  const previous = loadProgram(input, read(input).intent)
  if (operation === 'collect') {
    const { examples, counts } = await collectCases(previous, dirname(data), read(data))
    save(output, examples)
    console.log(JSON.stringify(counts))
  } else if (operation === 'revise') {
    const { candidate, before, after } = await reviseProgram(previous, read(data), model())
    save(output, candidate)
    console.log(JSON.stringify({ hash: digest(candidate), before, after }))
  } else if (operation === 'replay') {
    const checks = await runConditions(previous, read(data), {
      intent: previous.intent,
      before: '',
      after: '',
      fields: {},
    })
    console.log(JSON.stringify({ hash: digest(previous), checks }, null, 2))
  } else
    throw Error(
      'Expected compile intent.json R0.json, collect R0.json selection.json dev.json, revise R0.json dev.json R1.json or replay R0.json facts.json',
    )
}
