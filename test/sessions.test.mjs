import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { withDesktopSession } from '../src/cli.ts'

test('desktop cancellation and failure both await release exactly once', async () => {
  for (const cancel of [true, false]) {
    const controller = new AbortController()
    const events = []
    const monitor = {closed:false}
    const session = {
      cancel() { events.push('cancel') },
      async close() { await Promise.resolve(); events.push('close') },
    }
    await assert.rejects(withDesktopSession(session, controller.signal, monitor, async () => {
      if (cancel) controller.abort()
      else throw Error('step failed')
    }), cancel ? /abort/i : /step failed/)
    assert.equal(monitor.closed,true)
    assert.deepEqual(events,cancel ? ['cancel','close'] : ['close'])
  }
})

test('MCP creates one worker per target and waits for worker shutdown', {skip:process.platform==='win32'},async t=>{
  const root=mkdtempSync(join(tmpdir(),'picidae-managed-'))
  const worker=join(root,'worker.mjs')
  const log=join(root,'log')
  writeFileSync(worker,`#!/usr/bin/env node
import {appendFileSync} from 'node:fs'
import {createInterface} from 'node:readline'
const title=process.argv[process.argv.indexOf('--title')+1]
const log=event=>appendFileSync(process.env.LOG,event+' '+title+'\\n')
log('open')
let done=false
for await(const line of createInterface({input:process.stdin})){
 const {command}=JSON.parse(line)
 if(command==='read') console.log(JSON.stringify({hasA11y:true,fields:{},text:done?'Ready':'Waiting'}))
 else {done=true; console.log(JSON.stringify({decision:'dispatched',track:'semantic'}))}
}
log('close')
`,{mode:0o755})
  const cases=['Alpha','Beta'].map(window=>({window,scenario:window,steps:[{op:'click',target:'Go'}],checks:[{kind:'appears',target:'',expected:'Ready'}]}))
  writeFileSync(join(root,'plan.json'),JSON.stringify({version:1,intent:'Ready',cases}))
  const client=new Client({name:'desktop-test',version:'1'})
  t.after(async()=>{await client.close();rmSync(root,{recursive:true,force:true})})
  await client.connect(new StdioClientTransport({
    command:process.execPath,args:[resolve('src/mcp.ts'),'--root',root,'--allow-desktop'],
    env:{PATH:process.env.PATH,LOG:log,PICIDAE_NATIVE_BIN:worker},
  }))
  const r=await client.callTool({name:'picidae_run_desktop',arguments:{plan:'plan.json',routing:'semantic'}})
  assert.ok(!r.isError,JSON.stringify(r.content))
  const {overall,sessions}=r.structuredContent
  assert.equal(overall,'PASS')
  assert.equal(new Set(sessions.map(s=>s.id)).size,2)
  assert.ok(sessions.every(s=>s.closed && s.routing==='semantic'))
  assert.equal(readFileSync(log,'utf8'),'open Alpha\nclose Alpha\nopen Beta\nclose Beta\n')
})
