// Dedicated, disposable ego profile. No OS input, existing browser connection or host URL navigation.
import { accessSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

delete process.env.AGENT_API_KEY

if (process.platform === 'win32' && (!process.env.EGO_APP || !process.env.EGO_BROWSER)) {
  const app = join(process.env.ProgramFiles, 'Citro Labs', 'ego lite', 'Application')
  const version = readdirSync(app)
    .filter(v => /^\d+(\.\d+){3}$/.test(v))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
    .at(-1)
  process.env.EGO_APP ||= join(app, 'ego.exe')
  process.env.EGO_BROWSER ||= join(app, version, 'ego-browser.exe')
}
if (process.argv[2] === '--check') {
  for (const path of [process.env.EGO_APP, process.env.EGO_BROWSER]) accessSync(path)
  process.exit(0)
}
process.argv.splice(2, 0, join(dirname(fileURLToPath(import.meta.url)), 'ego-probe.mjs'))
await import('../ego/with-browser.mjs')
