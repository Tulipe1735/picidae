// Run from online-mall or online-mall/web. All generated files stay outside the checkout.
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { execFileSync, spawn } from 'node:child_process'
import { runCli } from '../../src/cli.ts'

const { values: opts } = parseArgs({
  options: {
    repo: { type: 'string', default: '.' },
    intents: { type: 'string' },
    id: { type: 'string', default: 'merchant.login.invalid' },
    local: { type: 'string' },
    dist: { type: 'string' },
    endpoint: { type: 'string', default: 'http://127.0.0.1:3425/v1' },
    model: { type: 'string', default: 'codex/gpt-6.1-terra' },
    saved: { type: 'boolean' },
    headless: { type: 'boolean' },
    'no-open': { type: 'boolean' },
  },
})
const demo = import.meta.dirname
const root = resolve(opts.repo)
const repo = existsSync(join(root, 'web', 'merchant.html')) ? join(root, 'web') : root
if (!existsSync(join(repo, 'merchant.html'))) throw Error('Run from online-mall or online-mall/web.')
if (opts.local && opts.dist) throw Error('Choose --local or --dist.')
if (opts.saved && (opts.intents || opts.id !== 'merchant.login.invalid')) {
  throw Error('--saved is for the bundled login example only.')
}
const sample = join(demo, 'intent.md')
const intent = opts.saved ? sample : opts.intents ? resolve(opts.intents)
  : [join(repo, 'verification', 'intent.md'), join(repo, 'intent.md'), join(root, 'intent.md'), sample].find(existsSync)
const out = mkdtempSync(join(tmpdir(), 'picidae-'))
const plan = opts.saved ? join(demo, 'terra-plan.json') : join(out, 'plan.json')
const report = join(out, 'replay')
console.log('Intent:', intent, '\nPlan:', plan, '\nOutput:', out)
const args = ['run', '--repo', repo, '--intents', intent, '--target', 'web', '--plan', plan,
  '--out', report, '--web-backend', 'playwright', '--widths', '1200', '--embed']
if (!opts.headless) args.push('--headed')
if (!opts.saved) {
  execFileSync(process.execPath, [join(demo, 'generate.mjs'), repo, intent, opts.id, plan], {
    stdio: 'inherit',
    env: { ...process.env, PROVIDER: 'openai', MODEL: opts.model, ENDPOINT: opts.endpoint },
  })
  args.push('--provider', 'openai', '--model', opts.model, '--endpoint', opts.endpoint)
}
if (opts.local) {
  args.push('--local', opts.local)
} else {
  const dist = opts.dist ? resolve(opts.dist) : join(out, 'site')
  if (!opts.dist) {
    execFileSync('bun', ['run', 'vite', 'build', '--outDir', dist], {
      cwd: repo, stdio: 'inherit', env: { ...process.env, VITE_MALL_CHANNEL_KEY: 'pk_browser_demo' },
    })
  }
  args.push('--dist', dist)
}
process.exitCode = await runCli(args)
if (process.platform === 'win32' && !opts['no-open']) {
  spawn('explorer.exe', [join(report, 'report.html')], { stdio: 'ignore', detached: true }).unref()
}
