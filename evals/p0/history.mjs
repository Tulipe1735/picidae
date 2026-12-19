import {readFileSync,writeFileSync} from 'node:fs'
import {sha} from '../../src/source.ts'
import {performStep} from '../../src/executor.ts'
import {evaluate} from '../../src/oracle.ts'
import {siteFor,readWitness,button} from './site.mjs'
import {launchHeadlessChrome,compileB1Body,createPlaywrightExpect} from '../baseline-b1-playwright.mjs'
import {mulberry32} from '../compare-b0.mjs'
import {shuffleArms} from '../compare-p0.mjs'
import cases from './cases.json' with {type:'json'}
import witnesses from '../../results/p0/witness.json' with {type:'json'}

const selected=cases.filter(c=>witnesses.find(w=>w.id===c.id)?.eligible)
const frozen=selected.map(c=>JSON.parse(readFileSync('results/p0/'+c.id+'.json')))
const hashes=frozen.map(r=>[r.id+'.json',sha(JSON.stringify(r.plans))]).sort()
const reviewed='aea50f92b75285914d1744b1e29e4856e14f7c9f656d72f2b6cdfcf4d0e8935e'
if(sha(JSON.stringify(hashes))!==reviewed)throw Error('Review generated Playwright code before updating the approved digest')
const rng=mulberry32(42)
const browser=await launchHeadlessChrome()
const rows=[]
async function run(c,arm,plan,side){
  const site=siteFor(c,side)
  const ctx=await browser.newContext({baseURL:site.host,viewport:{width:1000,height:800},serviceWorkers:'block',reducedMotion:'reduce'})
  const row={id:c.id,arm,side,errors:[],dialogs:[]}
  try{
    const page=await ctx.newPage()
    page.setDefaultTimeout(4000)
    page.on('pageerror',e=>row.errors.push(e.message))
    page.on('dialog',async d=>{row.dialogs.push(d.message());await d.dismiss()})
    await page.addInitScript(()=>{
      window.actual=[]
      document.addEventListener('click',e=>window.actual.push(e.target.innerText?.trim()??''),true)
    })
    await site.attach(ctx,{started:true,startup:[],requests:[],errors:row.errors,dialogs:row.dialogs})
    try{
      if(arm==='B1'){
        await compileB1Body(plan.testBody).fn(page,createPlaywrightExpect(site.host),site.host)
        row.verdict='PASS'
      }else{
        await page.goto(plan.path)
        const before=await page.locator('body').innerText()
        for(const step of plan.steps)await performStep(page,step)
        const after=[await page.locator('body').innerText(),...row.dialogs].join('\n')
        const check=plan.checks[0],fields={}
        if(check.kind==='value'){
          const field=check.target==='input:1'?page.locator('input').first():button(page,check.target)
          fields[check.target]=await field.inputValue()
        }
        row.check=await evaluate(check,{before,after,fields,requests:[]})
        row.verdict=row.check.status
      }
    }catch(e){
      row.verdict=e.isAssertion?'FAIL':'BLOCKED'
      row.reason=e.message.split('\n')[0].slice(0,250)
    }
    if(row.errors.length)row.verdict='BLOCKED'
    row.actual=await page.evaluate(()=>window.actual)
    row.observed=await readWitness(page,row.dialogs,c)
    return row
  }finally{await ctx.close()}
}
try{
 for(const [i,c] of selected.entries()){
  const f=frozen[i]
  if(f.parent!==c.parent||f.planHash!==sha(JSON.stringify(f.plans)))throw Error(c.id)
  for(const arm of shuffleArms(['D','V','P','B1'],rng)){
    if(f.plans[arm].blocked)continue
    for(const side of shuffleArms(['fixed','parent'],rng)){
      const row=await run(c,arm,f.plans[arm],side)
      console.log(c.id,arm,side,row.verdict)
      rows.push(row)
    }
  }
 }
 writeFileSync('results/p0/history.json',JSON.stringify({browser:browser.version(),hashes,rows},null,2)+'\n',{flag:'wx'})
}finally{await browser.close()}
