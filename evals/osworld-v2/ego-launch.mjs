// Dedicated, disposable ego profile. No OS input, existing browser connection or host URL navigation.
import { readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

if (process.platform === 'win32') {
  const app = join(process.env.ProgramFiles, 'Citro Labs', 'ego lite', 'Application')
  const version = readdirSync(app)
    .filter(v => /^\d+(\.\d+){3}$/.test(v))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
    .at(-1)
  process.env.EGO_APP ||= join(app, 'ego.exe')
  process.env.EGO_BROWSER ||= join(app, version, 'ego-browser.exe')
}
process.argv.splice(2, 0, join(dirname(fileURLToPath(import.meta.url)), 'ego-probe.mjs'))
await import('../ego/with-browser.mjs')
