import {chromium} from 'playwright-core'
import {execFileSync, spawn} from 'node:child_process'
import {readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import {once} from 'node:events'
import {findChromeExecutable} from '../../src/executor.ts'
import {makeSite} from '../../src/site.ts'
import {evaluate} from '../../src/oracle.ts'
import {vision} from '../../evals/cu-benchmark/vision.mjs'

const [dir,build]=process.argv.slice(2)
const plan=JSON.parse(readFileSync(join(dir,'plan.json')))
const test=plan.cases[0]
if (!process.env.SCREEN_ID || process.env.SCREEN_ID!==process.env.DISPLAY || process.env.DISPLAY===':0') throw Error('Use a private Xvfb display')
const x=(...args)=>execFileSync('xdotool',args.map(String),{encoding:'utf8'}).trim()
const contexts=[]
const profiles=[]
async function windowAt(title,left,top,width,height){
 const profile=mkdtempSync(join(dir,'profile-'))
 profiles.push(profile)
 mkdirSync(join(profile,'Default'))
 writeFileSync(join(profile,'Default','Preferences'),JSON.stringify({translate:{enabled:false},intl:{accept_languages:'zh-CN,zh,en'}}))
 const ctx=await chromium.launchPersistentContext(profile,{
  executablePath:findChromeExecutable(),headless:false,chromiumSandbox:true,viewport:null,
  locale:'zh-CN',serviceWorkers:'block',args:['--lang=zh-CN','--ozone-platform=x11','--force-device-scale-factor=1','--app=about:blank','--no-first-run','--disable-background-timer-throttling','--disable-renderer-backgrounding','--disable-backgrounding-occluded-windows','--disable-features=Translate','--window-size='+width+','+height,'--window-position='+left+','+top]})
 contexts.push(ctx)
 const page=ctx.pages()[0]
 await page.setContent('<title>'+title+'</title>')
 await sleep(500)
 const id=x('search','--onlyvisible','--name',title).split('\n').at(-1)
 x('windowmove',id,left,top)
 x('windowsize',id,width,height)
 await sleep(400)
 const size=await page.evaluate(()=>[innerWidth,innerHeight])
 console.log(title,id,size,x('getwindowgeometry',id))
 return {page,ctx,id,size}
}
const calls=[]
let rec,writer
try {
 const desk=await windowAt('DeskPicidae',0,0,1920,1080)
 const ui=desk.page
 await ui.setContent(readFileSync(new URL('desktop.html',import.meta.url),'utf8'))
 const chromeHeight=1080-desk.size[1]
 x('windowsize',desk.id,1920,1080+chromeHeight)
 x('windowmove',desk.id,0,-chromeHeight)
 await sleep(300)
 const offset=0
 const mall=await windowAt('StorePicidae',930,offset+167,944,610)
 const page=mall.page
 const site=makeSite({dist:resolve(build)})
 const row={startup:[],requests:[],errors:[]}
 await site.attach(mall.ctx,row)
 await page.goto(site.host+test.path,{waitUntil:'networkidle'})
 await ui.evaluate(({plan,test})=>{
   document.getElementById('intent').textContent=plan.intent
   document.getElementById('source').textContent='online-mall/web  ·  '+plan.revision.slice(0,7)+'  ·  '+test.citations[1]
 },{plan,test})
 x('windowraise',mall.id)
 x('windowfocus','--sync',desk.id)
 x('mousemove',300,250,'click',1)
 await sleep(300)
 x('mousemove',38,89)
 await ui.locator('textarea').focus()
 if(!await ui.evaluate(()=>document.hasFocus() && document.activeElement.tagName==='TEXTAREA'))throw Error('Editor lacks focus')
 await ui.evaluate(()=>{window.lost=0;document.querySelector('textarea').oninput()})
 const t0=Date.now()
 const messages=[]
 async function log(text,status=''){
  const msg=((Date.now()-t0)/1000).toFixed(1).padStart(5)+' s    '+text
  console.log(msg)
  messages.push(msg)
  await ui.evaluate(([lines,status])=>{
   document.getElementById('log').textContent=lines.join('\n')
   document.getElementById('state').textContent=status
   document.getElementById('state').style.color=status==='FAIL'?'#ff987a':'#85ebca'
  },[messages.slice(-4),status])
 }
 await ui.evaluate(()=>{
  const start=Date.now()
  setInterval(()=>document.getElementById('time').textContent=new Date(Date.now()-start).toISOString().slice(14,19),250)
 })
 await log('已加载 Terra 生成的计划   ·   '+test.steps.length+' 个动作   /   '+test.checks.length+' 项检查')
 rec=spawn('ffmpeg',['-y','-loglevel','warning','-f','x11grab','-draw_mouse','1','-video_size','1920x1080','-framerate','24','-i',process.env.DISPLAY,'-an','-c:v','libx264','-threads','3','-preset','veryfast','-crf','16','-pix_fmt','yuv420p','-movflags','+faststart',join(dir,'screen.mp4')],{stdio:['pipe','ignore','inherit']})
 await sleep(900)
 const code=readFileSync(new URL('typing.txt',import.meta.url),'utf8')
 let sent='',stop=false
 const typing=(async()=>{
  for(let i=0;i<code.length&&!stop;i+=6){
   const chunk=code.slice(i,i+6)
   if(x('getwindowfocus')!==desk.id) throw Error('Foreground changed')
   writer=spawn('xdotool',['type','--delay','90','--',chunk])
   if((await once(writer,'exit'))[0]) throw Error('Keyboard injection failed')
   sent+=chunk
   writer=null
  }
 })()
 typing.catch(console.error)
 const before=await page.locator('body').innerText()
 row.started=true
 const [width,height]=mall.size
 for(const [i,step] of test.steps.entries()){
  const name=step.target==='#account'?'邮箱或手机号':step.target==='#password'?'密码':step.target
  await log('Terra 视觉定位   ·   '+name,(i+1)+' / '+test.steps.length)
  const point=await vision('terra','locate',{op:step.op,target:name},await page.screenshot(),calls)
  console.log(calls.at(-1))
  const px=Math.round(point.x*(width-1)/999),py=Math.round(point.y*(height-1)/999)
  await page.evaluate(({px,py})=>{
    const mark=document.createElement('div')
    mark.style.cssText='position:fixed;z-index:2147483647;pointer-events:none;border:3px solid #f07829;box-shadow:0 0 0 6px #f0782926;border-radius:50%;width:34px;height:34px;left:'+(px-17)+'px;top:'+(py-17)+'px'
    document.body.append(mark)
    mark.animate([{transform:'scale(1.8)'},{transform:'scale(.65)'},{transform:'scale(1)'}],{duration:950})
    setTimeout(()=>mark.remove(),1200)
  },{px,py})
  await sleep(550)
  const hit=await page.evaluateHandle(({px,py})=>{
   const node=document.elementFromPoint(px,py)
   return node?.closest('button,input') || node?.closest('label')?.control
  },{px,py})
  const target=hit.asElement()
  if(!target)throw Error('No control at Terra coordinates')
  if(step.op==='fill'){
   if(!await target.evaluate((el,selector)=>el.matches(selector),step.target))throw Error('Unexpected input')
   await target.evaluate(el=>el.focus({preventScroll:true}))
   for(const ch of step.value){await page.keyboard.insertText(ch);await sleep(105)}
   if(await target.inputValue()!==step.value)throw Error('Input mismatch')
  }else{
   if((await target.innerText()).trim()!==step.target)throw Error('Unexpected button')
   await target.evaluate(el=>el.click())
  }
  await hit.dispose()
  await log(step.op+'   '+step.target+'     ('+px+', '+py+')   ·   '+(calls.at(-1).ms/1000).toFixed(1)+' s')
  await sleep(1050)
 }
 const after=await page.locator('body').innerText()
 const checks=[]
 for(const check of test.checks){
  const result=await evaluate(check,{intent:plan.intent,before,after,requests:row.requests,path:test.path})
  checks.push(result)
  await log(check.kind+'   '+(check.expected||'后台请求 '+row.requests.length+' 次')+'   ·   '+result.status)
  await sleep(850)
 }
 stop=true
 await typing
 await sleep(350)
 const fg=await ui.evaluate(()=>({text:document.querySelector('textarea').value,lost:window.lost,focus:document.hasFocus()}))
 const intact=fg.focus && !fg.lost && fg.text.length>0 && sent===fg.text
 const verdict=intact&&checks.every(c=>c.status==='PASS')&&!row.errors.length?'PASS':'FAIL'
 await log('前台收到 '+fg.text.length+'/'+sent.length+' 字符   ·   失焦 '+fg.lost+' 次   ·   '+(intact?'与输入序列一致':'需检查'),verdict)
 writeFileSync(join(dir,'live.json'),JSON.stringify({calls,checks,row,fg,sent,intact,verdict},null,2))
 await sleep(4500)
} finally {
 writer?.kill()
 if(rec&&rec.exitCode===null){rec.stdin.write('q');await once(rec,'exit')}
 for(const ctx of contexts.reverse())await ctx.close()
 for(const profile of profiles)rmSync(profile,{recursive:true,force:true})
}
