/** Project the protected launcher's visual checkpoints into the same Picidae session as MCP. */
import { mkdirSync,writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { startVerification } from '../../src/verification-loop.ts'
import type { WebReplayOptions } from '../../src/replay.ts'
import type { VerificationPlan,VerificationReport } from '../../src/schemas.ts'

const lines=createInterface({input:process.stdin})[Symbol.asyncIterator]()
async function read(){
  const line=await lines.next()
  if(line.done) throw Error('Missing benchmark observation')
  return JSON.parse(line.value)
}
const init=await read()
const plan:VerificationPlan={version:1,intent:init.issue,cases:[{
  scenario:'Protected GUI replay',path:'/',
  steps:init.actions.map((action:string[])=>({op:action[0]==='type'?'fill':action[0],target:action.slice(1).join(','),value:action.slice(1).join(' ')})),
  checks:[{kind:'visual',target:'application',expected:init.expected,visual:{compareBeforeAfter:true}}]
}]}
async function replay(opts:WebReplayOptions):Promise<VerificationReport>{
  console.log(JSON.stringify({replay:init.actions}))
  const result=await read()
  if(!['PASS','FAIL','REVIEW'].includes(result.status) || !result.screenshots?.length) throw Error('Missing visual evidence')
  const report:VerificationReport={results:[{id:'1-'+init.width,scenario:plan.cases[0].scenario,status:result.status,
    actions:init.actions.map((args:string[])=>({args})),screenshots:result.screenshots,
    checks:[{...plan.cases[0].checks[0],actual:result.evidence,status:result.status,atStep:result.step}]}]}
  mkdirSync(opts.out,{recursive:true})
  writeFileSync(join(opts.out,'report.json'),JSON.stringify(report,null,2))
  return report
}
const loop=await startVerification({out:process.argv[2],plan,baseline:{},width:init.width,maxRounds:init.rounds,replay:{}},replay)
console.log(JSON.stringify(loop.info))
while(!loop.closed){
  if((await read()).command!=='verify')throw Error('Expected verify')
  console.log(JSON.stringify(await loop.verify({})))
}
