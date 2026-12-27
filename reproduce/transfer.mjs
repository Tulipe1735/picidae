import {readFileSync,writeFileSync} from 'node:fs'
import {modelClient} from '../src/model.ts'
import {digest,loadProgram,selfRefine} from '../src/task-program.ts'
import {evaluate} from './rsi.mjs'
const [target,output,...paths]=process.argv.slice(2)
const read=file=>JSON.parse(readFileSync(file,'utf8'))
const load=file=>loadProgram(file,read(file).intent)
const previous=load(target+'/R0.json')
const lessons=paths.map(load)
if(!lessons.length || lessons.some(p=>!p.revision)) throw Error('No accepted source revisions')
const judge=modelClient({provider:'openai',model:process.env.PICIDAE_MODEL,endpoint:process.env.PICIDAE_ENDPOINT,retries:0})
const next=await selfRefine(previous,judge,lessons)
const rows=read(target+'/cases.json')
if(!rows.length || rows.some(r=>r.split!=='transfer'))throw Error('Expected transfer-only states')
const result={sources:lessons.map(digest),program:next,before:await evaluate(previous,rows),
  after:await evaluate(next,rows),usage:judge.usage}
writeFileSync(output,JSON.stringify(result,null,2)+'\n',{flag:'wx'})
