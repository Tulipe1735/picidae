import { mkdirSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { chromium } from 'playwright-core'
import { ask, modelClient, object, str } from '../../src/model.ts'
import { sha } from '../../src/source.ts'
import { makeSite } from '../../src/site.ts'
import { performStep } from '../../src/executor.ts'
import { evaluate } from '../../src/oracle.ts'

const [mode, dir] = process.argv.slice(2)
if (!dir || !['draft','review','replay','probe','feedback','verify'].includes(mode)) throw Error('Expected draft|review|replay|probe|feedback|verify OUT')
const root = resolve(dir)
const source = 'runs/p0/dec2/parent'
const read = file => readFileSync(file, 'utf8')
const load = file => JSON.parse(read(join(root, file + '.json')))
const save = (file, value) => writeFileSync(join(root, file + '.json'), JSON.stringify(value,null,2)+'\n',{flag:'wx'})
const base = read(join(source,'calc.js'))
if (sha(base) !== '51a0671e80f1bda3e900aae939c2ded122a31d9a2869f7432c7a9e91578e0825' ||
    sha(read(join(source,'index.html'))) !== '67ccf8af39aee02db004e8c295259a66b2e0c71aebae8b44e3395f9b816c4fcd') throw Error('Unexpected dec2 checkout')
const roles = [
  {name:'handleDigit', next:'operate', issue:'Ignore repeated decimal points within an operand. Each operand can have one decimal point. Keep other input behavior.'},
  {name:'operate', next:'display', issue:'Round arithmetic results to two fractional digits instead of one, omitting trailing zeros. Preserve chaining and input behavior.'},
]
const cases = [
  ['input','2.3.4','2.34'], ['precision','1/3=','0.33'],
  ['joint','1.2.3+0.0.4=','1.27'], ['chain','1.2.3+0.0.4+1=','2.27'],
  ['unchanged','2+3=','5'],
].map(([id,keys,expected])=>({id,steps:[...keys].map(target=>({op:'click',target})),check:{kind:'exact',target:'',expected}}))
const manifest = {base:sha(base), roles, cases, model:'codex/gpt-6.2-sol'}
if(mode==='draft'){
  mkdirSync(root)
  save('manifest',manifest)
} else if(JSON.stringify(load('manifest'))!==JSON.stringify(manifest)) throw Error('Changed protocol')
const followup = {
  requirement:'For halfway decimal results round to nearest hundredth with ties away from zero. A second decimal point in the same number must still be ignored.',
  visible:[['rounding','1.0.05+0=','1.01'],['negative','0-1.1.25=','-1.13']],
  withheld:[['add','2.6.75+0=','2.68'],['subtract','0-2.6.75=','-2.68'],
    ['divide','1.0.1/2=','0.51'],['negativeDivision','0-1.0.1/2=','-0.51'],
    ['below','1.0.04+0=','1'],['nonTie','0-1.1.24=','-1.12']],
}
if(mode==='probe') save('followup',followup)
if(['feedback','verify'].includes(mode) && JSON.stringify(load('followup'))!==JSON.stringify(followup))
  throw Error('Changed follow-up protocol')
const prompt = 'You are one developer on a shared calculator. Implement your issue only. Return replacement as the complete named JavaScript function without markdown or other code. Use handoff to describe your input/output contract and risks to the other developer. Do not edit other functions.'
async function develop(index, arm){
  const role = roles[index]
  const payload = {source:base, task:role.issue, name:role.name}
  if(arm!=='draft'){
    payload.previous = load('draft'+index).answer
    payload.instruction = 'Review your first draft and submit a final replacement. Keep it unchanged if correct.'
    if(arm!=='self')payload.peer = load('draft'+(1-index)).answer
    if(mode==='feedback'){
      payload.requirement=followup.requirement
      if(arm==='evidence'){
        const probe=load('probe')
        if(probe.manifestHash!==sha(JSON.stringify(followup)))throw Error('Stale probe')
        payload.feedback=followup.visible.map(([id,keys,expected])=>{
          const observed=probe.rows.find(r=>r.engine==='picidae'&&r.id===id)
          if(!observed||observed.status==='BLOCKED')throw Error('Missing evidence')
          return {keys,expected,observed:observed.actual,status:observed.status}
        })
      }
    }
  }
  const call = modelClient({provider:'openai', model:manifest.model, reasoning:'low', numPredict:2048})
  const started = Date.now()
  let retries = 0
  async function request(...args){
    for(;;){
      try {return await call(...args)} catch(error) {
        if(!/^Model HTTP (429|50[234])$/.test(error.message) || retries===4) throw error
        await wait(3000*++retries)
      }
    }
  }
  const answer = await ask(request,prompt,payload,object({replacement:str,handoff:str}),a=>{
    if(!a.replacement.trim().startsWith('function '+role.name+'('))throw Error('Return only '+role.name)
  })
  save(arm+index,{started,finished:Date.now(),retries,inputHash:sha(JSON.stringify([prompt,payload])),usage:call.usage,answer})
}
if(mode==='feedback'){
  for(const arm of ['control','evidence']) await Promise.all([0,1].map(i=>develop(i,arm)))
} else if(!['replay','probe','verify'].includes(mode)){
  for(const arm of mode==='draft'?['draft']:['self','peer'])await Promise.all([0,1].map(i=>develop(i,arm)))
} else {
  const browser = await chromium.launch({executablePath:process.env.CHROME})
  const rows=[]
  try {
    const builds = mode==='replay' ? {base:[],input:['draft0'],precision:['draft1'],merged:['draft0','draft1'],self:['self0','self1'],peer:['peer0','peer1']}
      : mode==='probe'?{initial:['draft0','draft1']}
      : {before:['draft0','draft1'],control:['control0','control1'],evidence:['evidence0','evidence1']}
    const additional = mode==='probe' ? followup.visible : [...followup.visible,...followup.withheld]
    const extra = additional.map(([id,keys,expected])=>({id,steps:[...keys].map(target=>({op:'click',target})),check:{kind:'exact',target:'',expected}}))
    const suite = mode==='replay'?cases:mode==='probe'?extra:[...cases,...extra]
    for(const [name,patches] of Object.entries(builds)){
      const dist=join(root,name)
      mkdirSync(dist)
      let js=base
      for(const key of patches.toReversed()){
        const role=roles[Number(key.at(-1))]
        const start=base.indexOf('function '+role.name+'(')
        const end=base.indexOf('function '+role.next+'(')
        if(start<0||end<=start)throw Error('Missing function boundary')
        js=js.slice(0,start)+load(key).answer.replacement+'\n\n'+js.slice(end)
      }
      for(const f of ['index.html','calcStyle.css'])copyFileSync(join(source,f),join(dist,f))
      writeFileSync(join(dist,'calc.js'),js)
      for(const c of suite){
        const pair=await Promise.all(['playwright','picidae'].map(async engine=>{
          const ctx=await browser.newContext({serviceWorkers:'block',viewport:{width:1000,height:800}})
          const row={name,engine,id:c.id,build:sha(js),errors:[],requests:[],startup:[],started:true}
          try{
            const site=makeSite({dist})
            await site.attach(ctx,row)
            const page=await ctx.newPage()
            page.on('pageerror',e=>row.errors.push(e.message))
            page.setDefaultTimeout(2500)
            await page.goto(site.host+'/')
            const before=await page.locator('body').innerText()
            for(const step of c.steps){
              if(engine==='picidae')await performStep(page,step)
              else await page.getByRole('button',{name:step.target,exact:true}).click()
            }
            const after=await page.locator('body').innerText()
            row.actual=await page.locator('#display').innerText()
            row.witness=row.actual===c.check.expected
            row.oracle=(await evaluate(c.check,{before,after,path:'/',requests:[]})).status
          }catch(e){row.errors.push(e.message)}
          finally{await ctx.close()}
          row.status=row.errors.length?'BLOCKED':row.oracle
          return row
        }))
        rows.push(...pair)
      }
      console.log(name,rows.filter(r=>r.name===name&&r.engine==='picidae').map(r=>r.actual??r.status))
    }
    save(mode==='replay'?'results':mode,{browser:browser.version(),manifestHash:sha(JSON.stringify(mode==='replay'?manifest:followup)),rows})
  } finally {await browser.close()}
}
