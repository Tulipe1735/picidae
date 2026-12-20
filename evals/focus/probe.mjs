import {chromium} from 'playwright-core'
import {execFileSync} from 'node:child_process'
import {setTimeout as wait} from 'node:timers/promises'
import assert from 'node:assert/strict'
if(!/^:\d{3,4}$/.test(process.env.DISPLAY)||process.env.P0_DISPLAY!==process.env.DISPLAY)throw Error('Require isolated display')
const x=(...args)=>execFileSync('xdotool',args.map(String),{encoding:'utf8',timeout:3000}).trim()
const launch=(pos,exe)=>chromium.launch({headless:false,executablePath:exe,args:['--window-position='+pos,'--window-size=700,600','--disable-background-networking']})
const target=await launch('0,0',process.env.CHROME)
const notes=await launch('800,0',process.env.NOTES_CHROME||process.env.CHROME)
try{
 const page=await target.newPage({viewport:null})
 await page.setContent('<title>Focus Target</title><button onclick="window.n++">Do</button><script>window.n=0</script>')
 const pad=await notes.newPage({viewport:null})
 await pad.setContent('<title>Focus Notes</title><textarea autofocus></textarea>')
 await wait(200)
 const id=x('search','--onlyvisible','--name','Focus Notes')
 const active=()=>x('getactivewindow')===id
 const cdp=await page.context().newCDPSession(page)
 const mouse=(type,x=20)=>cdp.send('Input.dispatchMouseEvent',{type,x,y:18,...(type==='mouseMoved'?{}:{button:'left',clickCount:1})})
 const actions={
   read:()=>page.evaluate(()=>document.body.innerText),
   domFocus:()=>page.evaluate(()=>document.querySelector('button').focus()),
   domClick:()=>page.evaluate(()=>document.querySelector('button').click()),
   move:()=>mouse('mouseMoved',200),
   press:()=>mouse('mousePressed',200),
   release:()=>mouse('mouseReleased',200),
   cdp:async()=>{await mouse('mousePressed');await mouse('mouseReleased')},
   playwright:()=>page.mouse.click(20,18),
   locator:()=>page.locator('button').click(),
 }
 for(const [name,act] of Object.entries(actions)){
  x('windowactivate','--sync',id)
  x('mousemove','--window',id,40,105,'click',1)
  await pad.locator('textarea').click()
  await pad.locator('textarea').fill('')
  await wait(100)
  assert(active())
  x('type','abc')
  await wait(60)
  assert.equal(await pad.locator('textarea').inputValue(),'abc')
  await pad.locator('textarea').fill('')
  const before=await page.evaluate(()=>window.n)
  assert(active())
  await act()
  await wait(75)
  const kept=active()
  const title=x('getactivewindow','getwindowname')
  x('type','xyz')
  await wait(80)
  const received=await pad.locator('textarea').inputValue()
  console.log(JSON.stringify({browser:target.version(),notes:notes.version(),name,kept,title,received,clicks:await page.evaluate(()=>window.n)-before,domFocus:await pad.evaluate(()=>document.hasFocus())}))
  if(name==='playwright'&&(!kept||received!=='xyz'))process.exitCode=1
 }
}finally{await notes.close();await target.close()}
