// Run a Node entry point against a disposable ego(lite) instance on the same OS.
import {spawn} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {connectSpace} from '../../src/ego-bridge.ts'

const entry=process.argv.slice(2)
const headed=entry[0]==='--headed'
if(headed)entry.shift()
if(!process.env.EGO_APP||!entry.length)throw Error('Set EGO_APP to the ego(lite) executable and supply a Node entry point')
const dir=await mkdtemp(join(tmpdir(),'picidae-ego-'))
process.env.EGO_SERVER_NAME='picidae-'+randomUUID()
const browser=spawn(process.env.EGO_APP,[
  '--user-data-dir='+dir,'--ego-server-name='+process.env.EGO_SERVER_NAME,...(headed?['--window-size=800,640']:['--headless=new']),
  '--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-sync',
  '--disable-gpu','--disable-component-update','--proxy-server=http://127.0.0.1:1','about:blank',
],{windowsHide:!headed,stdio:'ignore'})
const exited=once(browser,'exit').catch(()=>{})
try{
 await once(browser,'spawn')
 await wait(2500)
 if(browser.exitCode!==null)throw Error('ego(lite) stopped during startup')
 const session=await connectSpace()
 await session.close()
 const node=spawn(process.execPath,entry,{stdio:'inherit',env:{...process.env,PICIDAE_EGO_PID:String(browser.pid)}})
 const [code]=await once(node,'exit')
 process.exitCode=code??1
}finally{
 if(browser.pid&&browser.exitCode===null)browser.kill()
 await exited
 await rm(dir,{recursive:true,force:true,maxRetries:8,retryDelay:250})
}
