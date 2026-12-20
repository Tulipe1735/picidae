import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {setTimeout as wait} from 'node:timers/promises'
import {resolve} from 'node:path'
import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'
import {connectSpace} from '../../src/ego-bridge.ts'

assert.equal(process.platform,'win32')
const pid=process.env.PICIDAE_EGO_PID
assert(pid)
const browser=await chromium.launch(process.env.FOCUS_CHROME?{executablePath:process.env.FOCUS_CHROME,headless:false,args:['--window-size=800,640','--disable-background-networking']}:{channel:'chrome',headless:false,args:['--window-size=800,640','--disable-background-networking']})
const observer=spawn('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',resolve('evals/focus/window.ps1')],{windowsHide:true,stdio:['pipe','pipe','inherit']})
const lines=createInterface({input:observer.stdout})[Symbol.asyncIterator]()
async function sample(command=pid){
  observer.stdin.write(command+'\n')
  const {value}=await lines.next()
  if(!value)throw Error('Foreground observer stopped')
  const [active,losses,visible,egoActive]=value.split(',').map(Number)
  return {active,losses,visible,egoActive}
}
async function arm(){
  await sample('arm')
  await wait(150)
  const before=await sample()
  assert(before.visible>0,'No visible ego window')
  assert.equal(before.active,1,'Test window not foreground')
  assert.equal(before.losses,0)
}
let space
try{
 const page=await browser.newPage()
 const html='<button style="width:100px;height:60px" onclick="window.n++">Do</button><script>window.n=0</script>'
 await page.setContent(html)
 await arm()
 space=await connectSpace()
 const created=await sample()
 await space.call('goto','data:text/html,'+encodeURIComponent(html))
 const navigated=await sample()
 const version=await space.call('cdp','Browser.getVersion',{})
 console.log(JSON.stringify({chrome:browser.version(),ego:space.version,engine:version.product,headless:version.userAgent.includes('HeadlessChrome'),created,navigated,visibility:await space.call('evaluate','document.visibilityState')}))
 const pw=await page.context().newCDPSession(page)
 const cdp=async send=>{
   for(const type of ['mousePressed','mouseReleased'])await send('Input.dispatchMouseEvent',{type,x:20,y:20,button:'left',clickCount:1})
 }
 const actions={
   chromeCDP:()=>cdp((m,p)=>pw.send(m,p)),
   chromeLocator:()=>page.locator('button').click(),
   egoCDP:()=>cdp((m,p)=>space.call('cdp',m,p)),
   egoSDK:()=>space.call('click','button')
 }
 for(let i=0;i<3;i++)for(const [name,act] of Object.entries(actions)){
   const read=()=>name.startsWith('ego')?space.call('evaluate','window.n'):page.evaluate(()=>window.n)
   const n=await read()
   await arm()
   await act()
   await wait(150)
   const after=await sample()
   const clicks=await read()-n
   console.log(JSON.stringify({name,i,clicks,...after}))
   assert.equal(clicks,1)
 }
}finally{
 observer.stdin.end('stop\n')
 await browser.close()
 await space?.close()
}
