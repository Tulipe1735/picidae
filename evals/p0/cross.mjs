import {chromium} from 'playwright-core'
import {execFileSync} from 'node:child_process'
import {setTimeout as wait} from 'node:timers/promises'
import {readFileSync,writeFileSync} from 'node:fs'
import {sha} from '../../src/source.ts'
import {performStep} from '../../src/executor.ts'
import {evaluate} from '../../src/oracle.ts'
import {mulberry32} from '../compare-b0.mjs'
import {shuffleArms} from '../compare-p0.mjs'

const second=process.argv.includes('--webplus2')
const extension=process.argv.includes('--webplus')||second
const control=process.argv.includes('--locator-control')
const sensitivity=process.argv.includes('--chrome157')
if(sensitivity&&!control&&!extension)throw Error('Choose a visible control or extension')
const study=second?'webplus2':extension?'webplus':'p0'
const {open,button,readWitness}=await import('../'+study+'/site.mjs')
const cases=JSON.parse(readFileSync('evals/'+study+'/cases.json'))
const dir='results/'+study+'/'
const witnesses=JSON.parse(readFileSync(dir+'witness.json'))
if(!/^:\d{3,4}$/.test(process.env.DISPLAY)||process.env.P0_DISPLAY!==process.env.DISPLAY)throw Error('Use display.sh')
const x=(...args)=>execFileSync('xdotool',args.map(String),{encoding:'utf8',timeout:3000}).trim()
if(x('getdisplaygeometry')!=='1600 1000')throw Error('Unexpected display')
const pilot=process.argv.includes('--pilot')
if((extension&&control)||(pilot&&(extension||control)))throw Error('Choose one study')
const launch=(position,size)=>chromium.launch({headless:false,executablePath:process.env.CHROME,
  args:['--window-position='+position,'--window-size='+size,'--force-device-scale-factor=1','--disable-background-networking','--disable-dev-shm-usage']})
const browser=await launch('0,0','1090,960')
if((extension||control)&&browser.version()!==(sensitivity?'157.0.8103.78':'143.0.7499.40')){
  await browser.close()
  throw Error('Unexpected Chrome build')
}
const notes=await launch('1100,0','480,640')
const pad=await notes.newPage({viewport:null})
await pad.setContent('<title>P0 Typist</title><textarea autofocus></textarea>')
async function find(title){for(let i=0;i<30;i++){await wait(60);try{return x('search','--onlyvisible','--name',title).split('\n').at(-1)}catch{}}throw Error(x('search','--onlyvisible','--name','.', 'getwindowname','%@'))}
const focus=id=>x('windowactivate','--sync',id)
const noteId=await find('P0 Typist')
x('windowmove',noteId,1100,0)
await pad.evaluate(()=>{window.loss=0;window.addEventListener('blur',()=>window.loss++)})
const foreground=()=>x('getactivewindow')===noteId
const rng=mulberry32(42)

async function trial(c,plan,{side,route,load}){
 const {page,ctx,errors,dialogs}=await open(browser,c,side,plan.path)
 const record={side,route,load,errors,dialogs,sent:'',focusLoss:0}
 try{
  await page.evaluate(()=>{
    document.title='P0 Target'
    window.actual=[]
    sessionStorage.removeItem('__p0_actual')
    document.addEventListener('click',e=>{
      const label=e.target.innerText?.trim()??''
      window.actual.push(label)
      sessionStorage.setItem('__p0_actual',JSON.stringify(window.actual))
    },true)
  })
  const id=await find('P0 Target')
  x('windowmove',id,0,0)
  x('windowsize',id,1090,960)
  await wait(65)
  await pad.locator('textarea').fill('')
  focus(noteId)
  x('mousemove',1150,125,'click',1);await pad.locator('textarea').click()
  await wait(45)
  if(!foreground())throw Error('Typist not foreground')
  x('type','abc')
  await wait(80)
  if(await pad.locator('textarea').inputValue()!=='abc')throw Error('Failed foreground calibration')
  await pad.locator('textarea').fill('')
  await pad.evaluate(()=>{window.loss=0})
  const before=await page.locator('body').innerText()
  const offsets=await page.evaluate(()=>[screenX+(outerWidth-innerWidth)/2,screenY+outerHeight-innerHeight-(outerWidth-innerWidth)/2,innerWidth,innerHeight])
  record.geometry=offsets
  for(const step of plan.steps){
    if(extension&&step.op!=='click')throw Error('Unsupported action in click study')
    if(route==='locator')await button(page,step.target).click()
    else if(route==='semantic')await performStep(page,step)
    else{
      const loc=button(page,step.target)
      await loc.scrollIntoViewIfNeeded()
      const box=await loc.boundingBox()
      const px=Math.round(box.x+box.width/2),py=Math.round(box.y+box.height/2)
      if(px<0||py<0||px>=offsets[2]||py>=offsets[3])throw Error('Outside viewport')
      if(route==='global')x('mousemove',Math.round(px+offsets[0]),Math.round(py+offsets[1]),'click','--delay','10',1)
      else if(route!=='no-click')await page.mouse.click(px,py)
    }
    await wait(55)
    if(!foreground())record.focusLoss++
    if(load==='typing'){
      x('type','--delay','25','xyz')
      record.sent+='xyz'
    }
    await wait(45)
    if(!foreground())focus(noteId)
    await wait(35)
  }
  const after=[await page.locator('body').innerText(),...dialogs].join('\n')
  const checks=[]
  for(const check of plan.checks){
    const fields={}
    if(check.kind==='value'){
      const field=check.target==='input:1'?page.locator('input').first():button(page,check.target)
      fields[check.target]=await field.inputValue()
    }
    checks.push(await evaluate(check,{before,after,fields,path:new URL(page.url()).pathname,requests:[]}))
  }
  record.check=checks[0]
  if(extension)record.checks=checks
  record.verdict=errors.length||!checks.length?'BLOCKED':checks.some(x=>x.status==='FAIL')?'FAIL':checks.every(x=>x.status==='PASS')?'PASS':'REVIEW'
 }catch(e){record.verdict='BLOCKED';record.error=e.message.split('\n')[0]}
 finally{
   record.observed=await readWitness(page,dialogs,c)
   record.actual=await page.evaluate(()=>{try{return JSON.parse(sessionStorage.getItem('__p0_actual')||'[]')}catch{return []}})
   record.received=await pad.locator('textarea').inputValue()
   record.blur=await pad.evaluate(()=>window.loss)
   await ctx.close()
 }
 return record
}
try{
 for(const c of cases){
  if(!witnesses.find(w=>w.id===c.id)?.eligible)continue

  const frozen=pilot?null:JSON.parse(readFileSync(dir+c.id+'.json'))
  if(!pilot&&sha(JSON.stringify(frozen.plans))!==frozen.planHash)throw Error('Modified plan')
  const plans=pilot?{pilot:{steps:c.clicks.split(' ').map(target=>({op:'click',target})),checks:[{kind:'exact',expected:c.expected,target:''}]}}:frozen.plans
  const queue=[]
  const routes=pilot?['no-click','global','directed','semantic']:control?['directed','locator']:extension?['global','directed','locator']:['global','directed','semantic']
  const loads=control||extension?['typing']:['idle','typing']
  for(const arm of Object.keys(plans)){
   if((control&&arm!=='D')||arm==='B1'||plans[arm].blocked)continue
   for(const route of routes)for(const load of loads)for(const side of ['parent','fixed']){
    queue.push({arm,route,load,side})
   }
  }
  const rows=[]
  const order=shuffleArms(queue,rng)
  if(process.env.P0_IDS&&!process.env.P0_IDS.split(',').includes(c.id))continue
  for(const spec of order){
    if(pilot&&(c.id!=='dec2'||spec.side!=='fixed'||spec.load!=='typing'))continue
    const row={arm:spec.arm,...await trial(c,spec.arm==='P3'?plans.P3.cases[0]:plans[spec.arm],spec)}
    if(!row.geometry)throw Error('Invalid setup: '+row.error)
    rows.push(row)
    if(pilot)console.log(row)
    else console.log(c.id,spec.arm,spec.route,spec.load,spec.side,row.verdict,row.observed,row.focusLoss,row.error||'')
  }
  const out=sensitivity?'results/webplus/chrome157/':control?'results/webplus/':dir
  if(!pilot)writeFileSync(out+(control?'control-':'')+c.id+'.cross.json',JSON.stringify({browser:browser.version(),planHash:frozen.planHash,rows},null,2)+'\n',{flag:'wx'})
 }
}finally{await notes.close();await browser.close()}
