import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { inferFileRoute, repository } from '../src/source.mjs'
import { generate } from '../src/agent.mjs'
import { makeSite } from '../src/site.mjs'
import { analyzeImpact } from '../src/impact.mjs'

function nextFixture(t, extra = {}) {
  const root = mkdtempSync(join(tmpdir(), 'next-fullstack-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const files = {
    ...extra,
    'src/app/layout.tsx': 'export default function RootLayout({ children }) { return <html><body>{children}</body></html> }',
    'src/app/page.tsx': 'export default function Home() { return <main><h1>Dashboard</h1><a href="/login">Login</a></main> }',
    'src/app/(auth)/login/page.tsx': 'import LoginForm from "@/components/LoginForm"\nexport default function Page() { return <LoginForm /> }',
    'src/components/LoginForm.tsx': `'use client'
export default function LoginForm() {
  return (
    <form>
      <label htmlFor="login-email">Email</label>
      <input id="login-email" name="email" type="email" />
      <label htmlFor="login-pass">Password</label>
      <input id="login-pass" name="password" type="password" />
      <button type="submit">Sign In</button>
    </form>
  )
}`,
    'src/app/(dashboard)/invoices/create/page.tsx': `'use client'
export default function CreateInvoicePage() {
  return (
    <form>
      <input name="amount" placeholder="Enter amount" />
      <button type="submit">Create Invoice</button>
    </form>
  )
}`,
    'src/app/api/invoices/route.ts': 'export async function POST() { return Response.json({ ok: true }) }',
    'src/pages/_app.tsx': 'export default function App({ Component, pageProps }) { return <Component {...pageProps} /> }',
    'src/pages/legacy-settings.tsx': 'export default function LegacySettings() { return <button>Save Settings</button> }',
  }
  for (const [rel, body] of Object.entries(files)) {
    const full = join(root, rel)
    mkdirSync(join(full, '..'), { recursive: true })
    writeFileSync(full, body)
  }
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { stdio: 'ignore' })
  git('init', '--quiet')
  git('add', '.')
  git('-c', 'user.name=NextTest', '-c', 'user.email=next@example.invalid', 'commit', '-qm', 'next fixture')
  return root
}

test('inferFileRoute handles Next.js App Router, route groups, parallel slots, and Pages Router', () => {
  assert.equal(inferFileRoute('app/page.tsx'), '/')
  assert.equal(inferFileRoute('src/app/(auth)/login/page.tsx'), '/login')
  assert.equal(inferFileRoute('src/app/(dashboard)/@modal/invoices/create/page.tsx'), '/invoices/create')
  assert.equal(inferFileRoute('apps/web/app/app.dub.co/(auth)/login/page.tsx'), '/login')
  assert.equal(inferFileRoute('apps/web/pages/auth/login.tsx'), '/auth/login')
  assert.equal(inferFileRoute('src/app/api/invoices/route.ts'), null)
  assert.equal(inferFileRoute('src/app/layout.tsx'), null)
  assert.equal(inferFileRoute('src/pages/index.tsx'), '/')
  assert.equal(inferFileRoute('src/pages/legacy-settings.tsx'), '/legacy-settings')
  assert.equal(inferFileRoute('src/pages/_app.tsx'), null)
  assert.equal(inferFileRoute('src/pages/api/health.ts'), null)
})

test('client component imported by Next.js page.tsx inherits file-system route and grounds end-to-end', async t => {
  const root = nextFixture(t)
  const repo = repository(root)

  const formBindings = repo.bindings('src/components/LoginForm.tsx')
  assert.ok(formBindings.some(r => r.file === 'src/app/(auth)/login/page.tsx' && r.text.includes('/login')))

  const invoiceBindings = repo.bindings('src/app/(dashboard)/invoices/create/page.tsx')
  assert.ok(invoiceBindings.some(r => r.text.includes('/invoices/create')))
  assert.ok(invoiceBindings.some(r => r.text.includes('name="amount"')))

  const intent = 'On the login page, fill Email with a@b.com and click Sign In, expect POST /api/auth/login and see "Welcome"'
  const replies = [
    {
      tasks: [{ trigger: 'On the login page, fill Email with a@b.com and click Sign In', outcome: 'expect POST /api/auth/login and see "Welcome"' }],
      keywords: ['login', 'LoginForm', 'Sign In'],
      blocked: '',
    },
    {
      network: { policy: 'unspecified', quote: '' },
      checks: [
        { kind: 'request', target: '', expected: 'POST /api/auth/login' },
        { kind: 'appears', target: '', expected: 'Welcome' },
      ],
      blocked: '',
    },
    {
      path: '/login',
      steps: [
        { op: 'fill', target: '#login-email', value: 'a@b.com' },
        { op: 'click', target: 'Sign In', value: '' },
      ],
      blocked: '',
    },
  ]
  const call = async () => JSON.stringify(replies.shift())
  const plan = await generate({ intent, repo, call, record() {} })
  assert.equal(plan.cases[0].path, '/login')
  assert.ok(plan.cases[0].citations.includes('src/app/(auth)/login/page.tsx:1'))
  assert.ok(plan.cases[0].citations.some(c => c.startsWith('src/components/LoginForm.tsx:')))
})

test('--local full-stack mode audits Server Actions & API calls, ignores Next.js RSC prefetches, and blocks external origins', async () => {
  assert.throws(() => makeSite({ local: 'http://example.com:3000' }), /loopback/)
  assert.throws(() => makeSite({ local: 'https://127.0.0.1:3000' }), /loopback/)
  assert.throws(() => makeSite({ dist: '/tmp', local: 'http://127.0.0.1:3000' }), /exactly one/)

  const site = makeSite({ local: 'http://127.0.0.1:3000' })
  assert.equal(site.bypass, '127.0.0.1')

  const row = { started: true, startup: [], requests: [], errors: [] }
  let httpHandler
  let wsHandler
  await site.attach({
    routeWebSocket(_, fn) { wsHandler = fn },
    route(_, fn) { httpHandler = fn },
  }, row)

  const send = async (method, url, type = 'fetch', headers = {}) => {
    let action = null
    await httpHandler({
      request: () => ({ method: () => method, url: () => url, resourceType: () => type, headers: () => headers }),
      continue() { action = 'continue' },
      abort() { action = 'abort' },
    })
    return action
  }

  // Next.js background RSC prefetch GET must continue AND NOT pollute row.requests (keeps noRequest clean).
  assert.equal(await send('GET', 'http://127.0.0.1:3000/dashboard?_rsc=abc12', 'fetch', { rsc: '1' }), 'continue')
  assert.equal(await send('GET', 'http://127.0.0.1:3000/invoices', 'fetch', { 'next-router-prefetch': '1' }), 'continue')
  assert.equal(await send('GET', 'http://127.0.0.1:3000/_next/static/chunk.js', 'script'), 'continue')
  assert.deepEqual(row.requests, [])

  // Next.js Server Action POST & API route calls MUST continue AND be recorded.
  assert.equal(await send('POST', 'http://127.0.0.1:3000/invoices/create', 'fetch', { 'next-action': 'deadbeef' }), 'continue')
  assert.equal(await send('POST', 'http://127.0.0.1:3000/api/invoices', 'fetch'), 'continue')
  assert.equal(await send('GET', 'http://127.0.0.1:3000/api/me', 'fetch'), 'continue')
  assert.deepEqual(row.requests, ['POST /invoices/create', 'POST /api/invoices', 'GET /api/me'])

  // External origins MUST be aborted and logged as error.
  assert.equal(await send('GET', 'https://tracker.invalid/pixel.js', 'script'), 'abort')
  assert.match(row.errors[0], /Blocked external origin/)

  // WebSocket: allow same-origin /_next/ HMR, block external/other WS.
  let hmrConnected = false
  wsHandler({ url: () => 'ws://127.0.0.1:3000/_next/webpack-hmr', connectToServer() { hmrConnected = true }, close() {} })
  assert.equal(hmrConnected, true)
  let otherClosed = false
  wsHandler({ url: () => 'wss://evil.invalid/ws', connectToServer() {}, close() { otherClosed = true } })
  assert.equal(otherClosed, true)
})

test('impact analyzer discovers Next.js App Router pages as uncoveredPages', t => {
  const root = nextFixture(t)
  const plansDir = mkdtempSync(join(tmpdir(), 'next-plans-'))
  t.after(() => rmSync(plansDir, { recursive: true, force: true }))
  writeFileSync(join(plansDir, 'login.json'), JSON.stringify({
    version: 1,
    intent: 'login test',
    cases: [{ citations: ['src/app/(auth)/login/page.tsx:1', 'src/components/LoginForm.tsx:6'] }],
  }))
  const report = analyzeImpact({ repoDir: root, plansDir })
  assert.deepEqual(report.brokenCitations, [])
  assert.ok(!report.uncoveredPages.includes('src/app/(auth)/login/page.tsx'))
  assert.ok(report.uncoveredPages.includes('src/app/(dashboard)/invoices/create/page.tsx'))
  assert.ok(report.uncoveredPages.includes('src/app/page.tsx'))
})

test('cite prefers route declaration over redirect href and prefers same-feature control file', async t => {
  const root = mkdtempSync(join(tmpdir(), 'next-affinity-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const files = {
    'app/settings/members/page.tsx': 'export default function Members() { return <form><a href="/login">Go</a><input id="email" /></form> }',
    'app/app.dub.co/(auth-marketing)/login/page.tsx': 'import EmailSignIn from "@/ui/auth/login/email-sign-in"\nexport default function Page() { return <EmailSignIn /> }',
    'ui/auth/login/email-sign-in.tsx': 'export default function EmailSignIn() { return <form><input id="email" /><button>Sign in</button></form> }',
  }
  for (const [rel, body] of Object.entries(files)) {
    const full = join(root, rel)
    mkdirSync(join(full, '..'), { recursive: true })
    writeFileSync(full, body)
  }
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { stdio: 'ignore' })
  git('init', '--quiet')
  git('add', '.')
  git('-c', 'user.name=T', '-c', 'user.email=t@e.invalid', 'commit', '-qm', 'init')
  const repo = repository(root)

  const intent = 'On the login page, fill email with a@b.com and click Sign in, expecting an error message.'
  const replies = [
    { tasks: [{ trigger: 'On the login page, fill email with a@b.com and click Sign in', outcome: 'expecting an error message.' }], keywords: ['login', 'email', 'Sign in'], blocked: '' },
    { network: { policy: 'unspecified', quote: '' }, checks: [{ kind: 'meaning', target: '', expected: 'Error message shown' }], blocked: '' },
    { path: '/login', steps: [{ op: 'fill', target: '#email', value: 'a@b.com' }, { op: 'click', target: 'Sign in', value: '' }], blocked: '' },
  ]
  const plan = await generate({ intent, repo, call: async () => JSON.stringify(replies.shift()), record() {} })
  // Must cite the real route page (not members/page.tsx redirect href) and the login component (not members/page.tsx #email)!
  assert.equal(plan.cases[0].citations[0], 'app/app.dub.co/(auth-marketing)/login/page.tsx:1')
  assert.ok(plan.cases[0].citations[1].startsWith('ui/auth/login/email-sign-in.tsx:'))
})

test('workspace aliases inherit only the importing app route, including modules and package src roots', t => {
  const page = 'apps/web/app/(site)/auth/setup/page.tsx'
  const view = 'apps/web/modules/auth/setup-view.tsx'
  const form = 'packages/forms/src/AdminUser.tsx'
  const root = nextFixture(t, {
    [page]: 'import Setup from "~/auth/setup-view"',
    [view]: 'import { AdminUser } from "@calcom/forms/AdminUser"',
    [form]: '<input name="username" />',
    'apps/web/app/alt/page.tsx': 'import Setup from "@modules/auth/setup-view"',
    'apps/other/app/wrong/page.tsx': 'import Setup from "~/modules/auth/setup-view"',
    'apps/other/modules/auth/setup-view.tsx': '<input name="unrelated" />',
  })
  const repo = repository(root)
  assert.deepEqual(repo.bindings(view).map(r => r.text).sort(),
    ['// route path: /alt', '// route path: /auth/setup', '<input name="username" />'])
  assert.ok(repo.bindings(form).some(r => r.file === page && r.line === 1))
})

test('three hops through page-client bind child controls, terminate cycles and exclude deeper descendants', t => {
  const page = 'apps/web/src/app/(auth)/register/page.tsx'
  const client = page.replace('page.tsx', 'page-client.tsx')
  const email = 'apps/web/src/ui/signup-email.tsx'
  const deeper = 'apps/web/src/ui/deeper.tsx'
  const repo = repository(nextFixture(t, {
    [page]: 'import Client from "./page-client"',
    [client]: 'import {\n  Form\n} from "@/ui/signup-form"',
    'apps/web/src/ui/signup-form.tsx': 'import Email from "./signup-email"',
    [email]: 'import Form from "./signup-form"\nimport Deep from "./deeper"\n<label>Work email</label>\n<Input type="email" />\n<Button\n type="submit"\n text="Sign Up" />',
    [deeper]: '<button>Too deep</button>',
  }))
  assert.ok(repo.bindings(email).some(r => r.file === page && r.text.endsWith('/register')))
  assert.ok(!repo.bindings(deeper).some(r => r.file === page))
  for (const file of [page, client]) {
    const rows = repo.bindings(file)
    assert.ok(rows.some(r => r.file === email && r.text.includes('Work email')))
    assert.equal(rows.filter(r => r.file === email && r.text.includes('Sign Up')).length, 1)
    assert.ok(!rows.some(r => r.file === deeper))
  }
})

test('named lazy and static route exports retain both paths and late submit labels within the cap', t => {
  const editor = 'src/merchant/pages/ProductEditPage.tsx'
  const repo = repository(nextFixture(t, {
    [editor]: ['export function NewProductPage() {}', 'export function EditProductPage() {}',
      ...Array(80).fill('<input name="field" />'), '<Button type="submit">', '保存草稿', '</Button>'].join('\n'),
    'src/merchant/router.tsx': 'const load = () => import("./pages/ProductEditPage.tsx")\npath: "/new",\ncomponent: lazyRouteComponent(load, "NewProductPage")',
    'src/merchant/other.tsx': 'import { EditProductPage } from "./pages/ProductEditPage"\nroute("/edit", EditProductPage)',
  }))
  const rows = repo.bindings(editor)
  assert.equal(rows.length, 52)
  assert.ok(rows.some(r => r.text.includes('/new')))
  assert.ok(rows.some(r => r.text.includes('/edit')))
  assert.ok(rows.slice(0, 6).some(r => r.line === 84 && r.text.includes('保存草稿')))
})

test('localized field and submit text cite tracked translations without exposing unrelated messages', t => {
  const locale = 'packages/i18n/locales/en/common.json'
  const form = 'apps/web/components/setup/AdminUser.tsx'
  const repo = repository(nextFixture(t, {
    [form]: '<EmailField name="email_address" />\n<Button type="submit">\n  {t("next")}\n</Button>',
    [locale]: '{\n  "email_address": "Email address",\n  "next": "Next",\n  "unrelated": "Unrelated"\n}',
  }))
  const labels = repo.bindings(form).filter(row => row.file === locale)
  assert.deepEqual(labels.map(row => row.line).sort(), [2, 3])
  assert.ok(labels.some(row => row.text.includes('Email address')))
  assert.equal(repo.search(['Unrelated']).length, 0)
})
