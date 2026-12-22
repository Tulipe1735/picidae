#!/usr/bin/env node
import { exit, versions } from 'node:process'

const [major, minor] = versions.node.split('.').map(Number)
if (major < 22 || (major === 22 && minor < 18)) {
  console.error(`picidae-mcp requires Node.js >= 22.18.0 (current: ${versions.node})`)
  exit(1)
}

await import('../src/mcp.ts')
