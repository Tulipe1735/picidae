import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { modelClient } from '../src/model.ts'
import { digest, loadProgram, reviseProgram, runConditions, selfRefine } from '../src/task-program.ts'

const read = path => JSON.parse(readFileSync(path, 'utf8'))
const stable = x => Array.isArray(x) ? x.map(stable) : x && typeof x === 'object'
  ? Object.fromEntries(Object.keys(x).sort().map(k => [k,stable(x[k])])) : x

export function split(rows) {
  const seen = new Set(), ids = new Set(), groups = {dev:[],holdout:[],transfer:[]}
  for (const {split,id,facts,ground_truth,source} of rows) {
    const key = digest(stable(facts))
    if (!id || !source || !Object.hasOwn(groups,split) || !facts || !['PASS','FAIL'].includes(ground_truth))
      throw Error('Need id, source, split, facts and whole-answer ground_truth')
    if (seen.has(key) || ids.has(id)) throw Error('Duplicate answer or evidence across splits')
    ids.add(id)
    seen.add(key)
    groups[split].push({split,facts,ground_truth})
  }
  if (!groups.dev.length || !groups.holdout.length) throw Error('Need dev and holdout')
  return groups
}

export async function evaluate(program, rows) {
  const results = []
  for (const {facts,ground_truth} of rows) {
    const started=performance.now()
    const checks = await runConditions(program,facts,{intent:program.intent,before:'',after:'',fields:{}})
    const verdict = checks.some(c=>c.status==='FAIL') ? 'FAIL' : checks.every(c=>c.status==='PASS') ? 'PASS' : 'UNKNOWN'
    results.push({verdict,ground_truth,elapsedMs:performance.now()-started})
  }
  return results
}

export async function experiment(dataset, out, judge) {
  const path = join(dataset,'R0.json')
  const r0 = loadProgram(path, read(path).intent)
  if (r0.revision !== 0) throw Error('Expected R0')
  const cases = read(join(dataset,'cases.json'))
  const groups = split(cases)
  mkdirSync(out,{recursive:true})
  const save = (file,data)=>writeFileSync(join(out,file),JSON.stringify(data,null,2)+'\n',{flag:'wx'})
  save('protocol.json',{cases:digest(cases),model:process.env.PICIDAE_MODEL,initial:digest(r0)})
  const revisions = {R0:r0}
  for (const method of ['rsi','self']) {
    let previous = r0
    for (let round=1; round<=2; round++) {
      const name = method+round
      try {
        previous = method==='rsi' ? (await reviseProgram(previous,groups.dev,judge)).candidate
          : await selfRefine(previous,judge)
      } catch(e) {
        if (!['No development error to correct','No improvement or development regression'].includes(e.message)) throw e
        save(name+'-rejected.json',{reason:e.message,retained:digest(previous)})
      }
      revisions[name]=previous
      save(name+'.json',previous)
    }
  }
  // Score only after both methods finish. No evaluation cases reach generation.
  const scores = {}
  for (const [name,program] of Object.entries(revisions)) {
    scores[name]={}
    for (const [group,rows] of Object.entries(groups)) scores[name][group]=await evaluate(program,rows)
  }
  save('scores.json',{scores,usage:judge.usage})
  return scores
}

if (import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  if (!process.env.PICIDAE_MODEL) throw Error('Set PICIDAE_MODEL')
  await experiment(process.argv[2],process.argv[3],modelClient({provider:'openai',model:process.env.PICIDAE_MODEL,
    endpoint:process.env.PICIDAE_ENDPOINT,retries:0}))
}
