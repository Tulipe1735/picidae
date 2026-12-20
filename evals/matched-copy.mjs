import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { createPlaywrightExecutor } from '../src/executor.ts'
import { makeSite } from '../src/site.ts'
import { modelClient } from '../src/model.ts'
import { sha } from '../src/source.ts'
import { buildMallSnapshotMulti, resolveMallRepo, replayPlanClean } from './eval-refactoring-negatives.mjs'
import { runSemanticPlaywright } from './semantic-playwright.mjs'
import cases from './refactoring-negatives.json' with { type: 'json' }
import archive from '../results/p0-4-refactoring-negatives-summary.json' with { type: 'json' }

const [out, repo] = process.argv.slice(2)
const mall = resolveMallRepo(repo)
const revision = execFileSync('git',['-C',mall,'rev-parse','HEAD'],{encoding:'utf8'}).trim()
if(revision!=='2adee59bdbfa0a44ae2a55265291089ae645fdbd')throw Error('Use archived mall revision 2adee59')
mkdirSync(out)
const reversals = {
  RN09:['11 位中国大陆手机号码','8 位中国大陆手机号码'],
  RN10:['正确的店员电子邮箱或 11 位开店申请手机号码','店员昵称'],
  RN12:['凭证校验未通过，请确认邮箱及密码后重试。','凭证校验通过，登录成功。'],
  RN13:['6 位纯数字','4 位纯数字'],
  RN14:['员工账号启用成功','员工账号启用失败','已完成开通，现可凭邮箱和密码进入平台管理台。','开通失败，目前无法登录。'],
}
function reverse(c) {
  const swaps = reversals[c.id.slice(0,4)]
  const patches = structuredClone(c.patches)
  for(let i=0;i<swaps.length;i+=2){
    const patch = patches.find(p=>p.replace.includes(swaps[i]))
    if(!patch)throw Error('Unmatched reversal')
    patch.replace=patch.replace.replace(swaps[i],swaps[i+1])
  }
  return patches
}
function actions({path,steps}){
  const q=JSON.stringify
  const lines=['await page.goto(new URL('+q(path)+',baseURL).href)','await checkpoint()']
  for(const step of steps){
    if(step.op==='click')lines.push('await page.getByRole("button",{name:'+q(step.target)+',exact:true}).click()')
    else if(step.op==='fill'&&step.target.startsWith('#'))lines.push('await page.locator('+q(step.target)+').fill('+q(step.value)+')')
    else throw Error('Unhandled action')
  }
  return lines.join(';\n')
}
const model='codex/gpt-6.2-sol'
const client=modelClient({provider:'openai',model,reasoning:'low',numPredict:4096})
const executor=await createPlaywrightExecutor()
const records=[]
const decisions=new Map()
const judge=async(system,data,schema)=>{
  const key=sha(JSON.stringify([system,data,schema]))
  if(!decisions.has(key)){
    for(let i=0;;i++)try{
      const raw=await client(system,data,schema)
      decisions.set(key,{data,raw})
      break
    }catch(e){
      if(!/^Model HTTP (429|50[234])$/.test(e.message)||i===3)throw e
      await wait((i+1)*2000)
    }
  }
  return decisions.get(key).raw
}
const clean=buildMallSnapshotMulti(mall)
try{
  for(const c of cases.filter(c=>c.stratum==='B')){
    const d=archive.cases.find(x=>x.id===c.id).D
    if(!d.steps){records.push({id:c.id,blocked:d.genError});continue}
    const testBody=actions(d)
    const record={id:c.id,testBody,checks:d.checks,versions:{}}
    for(const [version,patches] of Object.entries({clean:null,copy:c.patches,reversal:reverse(c)})){
      const build=patches?buildMallSnapshotMulti(mall,patches):clean
      try{
        const site=makeSite({dist:build.distDir,mocks:c.mocks||undefined})
        const common={executor,site,judge}
        const plan={intent:c.intent,checks:d.checks,testBody}
        const playwright=await runSemanticPlaywright({...common,plan})
        const picidae=await replayPlanClean({...common,plan:{intent:c.intent,cases:[d]}})
        record.versions[version]={playwright,picidae}
        console.log(c.id,version,playwright.status,picidae.status)
      }finally{if(patches)rmSync(build.temp,{recursive:true,force:true})}
    }
    records.push(record)
  }
  writeFileSync(join(out,'results.json'),JSON.stringify({revision,model,browser:executor.version,usage:client.usage,records,decisions:[...decisions.values()]},null,2)+'\n')
}finally{
  await executor.close()
  rmSync(clean.temp,{recursive:true,force:true})
}
