#!/usr/bin/env node
import { argv, exit, versions } from 'node:process'

const [major, minor] = versions.node.split('.').map(Number)
if (major < 22 || (major === 22 && minor < 18)) {
  console.error(`picidae requires Node.js >= 22.18.0 (current: ${versions.node})`)
  exit(1)
}

const { runCli } = await import('../src/cli.ts')

const shutdown = new AbortController()
const interrupt = (name) => shutdown.abort(Error('Interrupted by ' + name))
if (argv[2] === 'run') {
  process.once('SIGINT', interrupt)
  process.once('SIGTERM', interrupt)
}

try {
  process.exitCode = await runCli(argv.slice(2), { signal: shutdown.signal })
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err))
  process.exitCode = 1
}
