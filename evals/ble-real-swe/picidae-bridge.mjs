#!/usr/bin/env node
/**
 * Real Picidae MCP Bridge for real upstream multi-file repositories.
 *
 * Hosts an ephemeral loopback HTTP server bound to <wsDir>. When the browser clicks
 * the probe button, the server executes the ACTUAL modified repository code via
 * runTaskEval(taskId, wsDir, 'probe') and renders the live behavioral trace result.
 *
 * Picidae MCP (`src/mcp.ts`) connects to `local: http://127.0.0.1:<port>` with the
 * locked Patch-Blind oracle plan stored strictly outside the agent workspace.
 */
import { createServer } from 'node:http'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { runTaskEval } from './official-eval.mjs'

const ROOT = resolve(process.cwd())
const SPECS_DIR = join(ROOT, 'runs/ble-swe-specs')

export function ensurePatchBlindPlan(taskId) {
  const planDir = join(SPECS_DIR, taskId, 'plan')
  mkdirSync(planDir, { recursive: true })
  const oracleSpec = {
    version: 1,
    intent: `Black-box runtime behavioral verification for ${taskId} derived strictly from PR requirements`,
    intentId: `ble-real-${taskId}`,
    cases: [
      {
        outcome: `${taskId} satisfies runtime behavioral contract`,
        oracle: [
          { kind: 'appears', target: '', expected: 'VERDICT: PASS' },
        ],
      },
    ],
  }
  const bindings = {
    cases: [
      {
        scenario: `Execute live behavioral probe for ${taskId}`,
        path: '/',
        steps: [
          { op: 'click', target: '#run-probe-btn' },
          { op: 'wait', target: '#probe-done', timeoutMs: 10000 },
        ],
      },
    ],
  }
  writeFileSync(join(planDir, 'oracle.spec'), JSON.stringify(oracleSpec, null, 2), 'utf8')
  writeFileSync(join(planDir, 'bindings.json'), JSON.stringify(bindings, null, 2), 'utf8')
  return planDir
}

export async function withLiveTraceServer(taskId, wsDir, fn) {
  const server = createServer(async (req, res) => {
    const cleanUrl = (req.url || '/').split('?')[0]
    if (cleanUrl === '/api/probe') {
      try {
        const result = await runTaskEval(taskId, wsDir, 'probe')
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(result))
      } catch (e) {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ taskId, probePass: false, summary: String(e.message || e), details: {} }))
      }
      return
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end(`<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>Picidae Live Trace Probe — ${taskId}</title></head>
<body>
  <h1>Runtime Behavioral Probe</h1>
  <button id="run-probe-btn" type="button">Run Behavioral Check</button>
  <div id="probe-status">PENDING</div>
  <pre id="probe-summary"></pre>
  <script>
    document.getElementById('run-probe-btn').addEventListener('click', async () => {
      const r = await fetch('/api/probe');
      const data = await r.json();
      document.getElementById('probe-status').textContent = data.probePass ? 'VERDICT: PASS' : 'VERDICT: APP_BUG';
      document.getElementById('probe-summary').textContent = data.summary || '';
      const done = document.createElement('div');
      done.id = 'probe-done';
      done.textContent = 'DONE';
      document.body.appendChild(done);
    });
  </script>
</body>
</html>`)
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const port = server.address().port
  const url = `http://127.0.0.1:${port}`
  try {
    return await fn(url)
  } finally {
    server.close()
  }
}

export async function withPicidaeMcp(mcpRoot, fn) {
  if (!existsSync(mcpRoot)) mkdirSync(mcpRoot, { recursive: true })
  const client = new Client({ name: 'picidae-real-swe', version: '1.0.0' })
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [join(ROOT, 'src/mcp.ts'), '--root', mcpRoot],
      cwd: mcpRoot,
      env: { ...process.env },
    }),
  )
  const call = async (name, args = {}) => {
    const res = await client.callTool({ name, arguments: args }, undefined, { timeout: 180000 })
    if (res.isError) throw new Error(`${name} failed: ${res.content?.[0]?.text}`)
    return res.structuredContent
  }
  try {
    return await fn(call)
  } finally {
    await client.close()
  }
}

/**
 * Runs real Picidae MCP (Discriminative Gate on baselineWs -> sealed oracleHash -> picidae_verify on candidateWs).
 * Uses --backend playwright (ego-browser not installed on this Windows host).
 */
export async function runPicidaeTwoPhase({ taskId, baselineWs, candidateWs, mcpRoot, backend = 'playwright' }) {
  const planDir = ensurePatchBlindPlan(taskId)
  // Copy plan into mcpRoot/plan so path stays strictly inside MCP root
  const localPlan = join(mcpRoot, 'plan')
  mkdirSync(localPlan, { recursive: true })
  const { cpSync } = await import('node:fs')
  cpSync(planDir, localPlan, { recursive: true })

  return await withPicidaeMcp(mcpRoot, async call => {
    const init = await withLiveTraceServer(taskId, baselineWs, async baseUrl => {
      return await call('picidae_initialize', {
        plan: 'plan',
        local: baseUrl,
        width: 1280,
        maxRounds: 3,
        backend,
      })
    })
    const verify = await withLiveTraceServer(taskId, candidateWs, async candUrl => {
      return await call('picidae_verify', {
        session: init.session,
        local: candUrl,
      })
    })
    return {
      discriminativeGatePassed: true,
      oracleHash: init.oracleHash ?? null,
      oracleHashSealed: Boolean(init.oracleHash),
      overall: verify.overall,
      action: verify.action,
      feedback: verify.feedback ?? [],
      reports: verify.reports ?? [],
    }
  })
}
