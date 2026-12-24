import assert from 'node:assert/strict'
import { cpSync, mkdirSync, mkdtempSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

async function connect(t, root, ...options) {
  const client = new Client({name:'picidae-test',version:'1.0.0'})
  t.after(() => client.close())
  await client.connect(new StdioClientTransport({
    command:process.execPath,
    args:[resolve('src/mcp.ts'),'--root',root,...options],
    cwd:root,
  }))
  return client
}

test('MCP stdio discovery, root boundary, TLA and verification', async t => {
  mkdirSync('runs',{recursive:true})
  const root = mkdtempSync(resolve('runs/mcp-test-'))
  cpSync('demos/tla-toggle',join(root,'toggle'),{recursive:true})
  const client = await connect(t,root)
  const tools = (await client.listTools()).tools.map(tool=>tool.name).sort()
  assert.deepEqual(tools, [
    'picidae_doctor',
    'picidae_initialize',
    'picidae_report',
    'picidae_run',
    'picidae_tla',
    'picidae_validate',
    'picidae_verify',
  ])
  const runTool = (await client.listTools()).tools.find(t => t.name === 'picidae_run')
  assert.equal(runTool.inputSchema.properties.backend.default,'ego')
  const refused = await client.callTool({name:'picidae_run',arguments:{plan:'toggle',origin:'https://example.com',entries:['/']}})
  assert.equal(refused.isError,true)
  assert.match(refused.content[0].text,/allow-origin/)
  const call = async (name,args={}) => {
    const result = await client.callTool({name:'picidae_'+name,arguments:args})
    assert.ok(!result.isError, JSON.stringify(result.content))
    return result.structuredContent
  }
  const invalid = await client.callTool({name:'picidae_validate',arguments:{plan:'../outside'}})
  assert.equal(invalid.isError,true)
  assert.match(invalid.content[0].text,/outside project root/)
  const doctor = await call('doctor')
  assert.ok(doctor.checks.node.ok)
  const {plan,states,traces} = await call('tla',{spec:'toggle/oracle.tla.ts',controls:'toggle/controls.json'})
  assert.deepEqual([states,traces],[2,4])
  assert.equal((await call('validate',{plan})).cases,4)
  if (!process.env.PICIDAE_MCP_BROWSER_TEST) return
  const result = await call('run',{plan,dist:'toggle',backend:'playwright'})
  t.diagnostic(result.html)
  assert.equal(result.overall,'PASS')
  assert.equal(result.counts.PASS,8)
  assert.deepEqual(result.videos,[])
  assert.deepEqual(await call('report',{report:result.report}),result)
  writeFileSync(join(root,'toggle/index.html'),'<p>Power: OFF</p><button>Turn on</button><button>Turn off</button>')
  const init = await call('initialize',{plan,dist:'toggle',backend:'playwright'})
  const verify = () => call('verify',{session:init.session,dist:'toggle'})
  const fail = await verify()
  assert.equal(fail.action,'repair')
  assert.ok(fail.feedback.length)
  cpSync('demos/tla-toggle/index.html',join(root,'toggle/index.html'))
  const success = await verify()
  assert.equal(success.action,'submit')
  assert.equal(success.reports.length,1)
  const closed = await client.callTool({name:'picidae_verify',arguments:{session:init.session,dist:'toggle'}})
  assert.equal(closed.isError,true)
  writeFileSync(join(root,'toggle/index.html'),'<p>Power: OFF</p><button>Turn on</button><button>Turn off</button>')
  const recordVideo = Boolean(process.env.PICIDAE_MCP_VIDEO_TEST)
  const broken = await call('run',{plan,dist:'toggle',widths:[390],recordVideo,backend:'playwright'})
  if (recordVideo) {
    assert.equal(broken.videos.length,4)
    assert.ok(broken.videos.every(file => file.endsWith('.webm') && statSync(file).size > 0))
    assert.deepEqual((await call('report',{report:broken.report})).videos,broken.videos)
  }
  t.diagnostic(broken.html)
  assert.equal(broken.overall,'APP_BUG')
  assert.equal(broken.counts.APP_BUG,2)
  assert.equal(broken.issues.length,2)
})

test('MCP desktop control requires explicit opt-in', async t => {
  const client = await connect(t,process.cwd(),'--allow-desktop')
  assert.ok((await client.listTools()).tools.some(tool=>tool.name==='picidae_run_desktop'))
})
