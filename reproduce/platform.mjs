import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync,readFileSync,writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { findChromeExecutable } from '../src/executor.ts'

process.chdir(fileURLToPath(new URL('..',import.meta.url)))
const platform=process.argv[2] || process.platform
const out=resolve(process.env.PLATFORM_OUT || 'runs/platform-'+platform+'-'+Date.now())
mkdirSync(dirname(out),{recursive:true})
mkdirSync(out)
const results=[]
function save() {
  writeFileSync(join(out,'platform.json'),JSON.stringify({platform,host:process.platform,node:process.version,results},null,2))
}
if(platform==='web'){
  const server=createServer((_,res)=>{
    res.setHeader('content-type','text/html')
    res.end('<input aria-label="Title"><button onclick="localStorage.title=document.querySelector(\'input\').value;document.querySelector(\'output\').textContent=localStorage.title">Preview</button><output></output><script>document.querySelector("output").textContent=localStorage.title||""</script>')
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  let browser
  try{
    const executablePath=findChromeExecutable()
    browser=await chromium.launch(executablePath?{executablePath}:{channel:'chrome'})
    const url='http://127.0.0.1:'+server.address().port
    const human=await browser.newPage()
    await human.goto(url)
    await human.getByLabel('Title').focus()
    await human.evaluate(()=>{window.loss=0;document.querySelector('input').onblur=()=>window.loss++})
    for(const route of ['semantic','coordinates']){
      for(const n of [1,2,4,8]){
        const started=performance.now()
        const trials=[]
        for(let batch=0;batch<8;batch+=n){
          const contexts=await Promise.all(Array.from({length:n},()=>browser.newContext()))
          try{
            const pages=await Promise.all(contexts.map(c=>c.newPage()))
            await Promise.all(pages.map(p=>p.goto(url)))
            const previous=await human.evaluate(()=>window.loss)
            const phrase=randomUUID()
            await human.getByLabel('Title').fill('')
            const typing=human.getByLabel('Title').pressSequentially(phrase,{delay:10})
            const rows=await Promise.all(pages.map(async page=>{
              const marker=randomUUID()
              const empty=(await page.locator('output').innerText())===''
              const start=performance.now()
              if(route==='semantic'){
                await page.getByLabel('Title').fill(marker)
                await page.getByRole('button',{name:'Preview'}).click()
              }else{
                await page.mouse.click(40,16)
                await page.keyboard.insertText(marker)
                const rect=await page.locator('button').boundingBox()
                await page.mouse.click(rect.x+8,rect.y+8)
              }
              await page.reload()
              return {marker,empty,observed:await page.locator('output').innerText(),ms:performance.now()-start}
            }))
            await typing
            const stable=await human.getByLabel('Title').inputValue()===phrase && await human.evaluate(()=>window.loss)===previous
            trials.push(...rows.map(r=>({...r,stable,pass:stable && r.empty && r.observed===r.marker,
              foreign:rows.some(other=>other!==r && r.observed===other.marker)})))
          }finally{await Promise.all(contexts.map(c=>c.close()))}
        }
        const seconds=(performance.now()-started)/1000
        const passed=trials.filter(r=>r.pass).length
        results.push({route,n,seconds,passed,passedPerSecond:passed/seconds,browser:browser.version(),trials})
        save()
      }
    }
  }finally{
    await browser?.close()
    server.close()
  }
} else {
  if (platform!==process.platform || !['win32','darwin'].includes(platform)) throw Error('Use native Windows or macOS')
  const win=platform==='win32'
  for(const scenario of win?['win-tiered','win-canvas-tiered','win-canvas-restore']:['m5','m3','m4']){
    const path=join(out,scenario)
    const file=win?path+'.json':join(path,'report.json')
    const args=win?['evals/cu/win32.mjs','--scenario',scenario]:['evals/cu/macos.mjs','--scenario',scenario,'--out',path]
    if(win && scenario!=='win-tiered'){
      if(!process.env.CU_MODEL || !process.env.CU_ENDPOINT)throw Error('Set CU_MODEL and CU_ENDPOINT for Windows visual grounding')
      args.push('--model',process.env.CU_MODEL,'--endpoint',process.env.CU_ENDPOINT)
    }
    const proc=spawnSync(process.execPath,args,{env:{...process.env,PICIDAE_WINDOWS_REPORT:file},stdio:'inherit',timeout:300000})
    const report=JSON.parse(readFileSync(file,'utf8'))
    results.push({scenario,passed:report.passed,exit:proc.status})
    save()
  }
}
console.log(out)
if(results.some(r=>r.passed!==true && r.passed!==8))process.exitCode=1
