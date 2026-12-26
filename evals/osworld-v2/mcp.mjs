import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const { intent, port, snapshot, active, browserPort, program, model, endpoint } = JSON.parse(readFileSync(0, 'utf8'))
const session = randomUUID()
const client = new Client({ name: 'osworld-delivery', version: '1' })
try {
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      env: Object.fromEntries(
        ['WSL_DISTRO_NAME', 'WSL_INTEROP', 'EGO_APP', 'EGO_BROWSER', 'AGENT_API_KEY']
          .filter(k => process.env[k])
          .map(k => [k, process.env[k]]),
      ),
      args: [
        fileURLToPath(new URL('../../src/mcp.ts', import.meta.url)),
        '--vm-session',
        session,
        ...(snapshot ? ['--vm-snapshot', snapshot] : ['--vm-port', String(port)]),
        ...(active ? ['--vm-active'] : []),
        ...(browserPort ? ['--vm-browser-port', String(browserPort)] : []),
        ...(program ? ['--vm-program', program] : []),
        '--verifier-provider',
        'openai',
        '--verifier-model',
        model,
        '--verifier-endpoint',
        endpoint,
      ],
    }),
  )
  const result = await client.callTool(
    { name: 'picidae_verify_task_result', arguments: { intent, session } },
    undefined,
    { timeout: 290000 },
  )
  if (result.isError || !result.structuredContent) throw Error('MCP verification failed')
  console.log(JSON.stringify(result.structuredContent))
} finally {
  await client.close()
}
