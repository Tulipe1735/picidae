// Run from the project root. This is reverse-time selection against a fixed plan registry.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { analyzeImpact } from '../src/impact.mjs'
import { sha } from '../src/source.mjs'

const mall = resolve(process.argv[2] || '../online-mall/web')
const output = process.argv[3] || 'runs/exp-impact-history.json'
const registry = {
  login: 'replay-v3-login-success/plan.json',
  wrong: 'replay-merchant-login-wrong/plan.json',
  activate: 'replay-merchant-activate-submit/plan.json',
  short: 'blind-plans-v3/blind-merchant-activate-short-code.json',
  register: 'register-final/plan.json',
  product: 'replay-v4-product-new/plan.json',
  platform: 'blind-plans-v3/blind-platform-login-success.json',
  invite: 'invite-final/plan.json',
  employee: 'blind-plans-v3/blind-platform-activate-submit.json',
}
const plans = Object.keys(registry)
const merchant = ['login', 'wrong', 'activate', 'short', 'register', 'product']
// Manually reviewed scenarios. Count page edits including styling, entry guards and
// session/bootstrap dependencies. Exclude unrelated sibling routes and their menus.
const labels = {
  '346e989': [['login', 'product'], 'Shop identity now requires avatar and version on successful login and authorized entry'],
  ee55b23: [['login', 'wrong', 'register'], 'Shared login changes to account field and new registration flow'],
  d50fdc7: [['login', 'product'], 'Legacy shop identity parsing restored'],
  a3f9f15: [['login', 'product'], 'Shop identity parser now consumes optional description'],
  e53699d: [merchant, 'Root merchant guard restores session before page entry'],
  '84f2937': [plans, 'UUID compatibility in both entry points and session setup'],
  d3971b0: [['login', 'wrong', 'product'], 'Merchant login and product editor layout edits'],
  '2c3a508': [['product'], 'Lazy route loader for product creation'],
}
const work = mkdtempSync(join(tmpdir(), 'impact-history-'))
const repoDir = join(work, 'web')
const plansDir = join(work, 'plans')
const git = (...args) => execFileSync('git', ['-C', repoDir, ...args], { encoding: 'utf8' }).trim()
const planNames = rows => rows.map(r => r.plan.replace(/\.json$/, '')).sort()
const analyze = args => analyzeImpact({ repoDir, plansDir, ...args })
const ratio = (n, d) => d ? +(n / d).toFixed(5) : null
function metrics(rows) {
  let tp = 0, fp = 0, fn = 0
  for (const r of rows) {
    tp += r.selected.filter(x => r.expected.includes(x)).length
    fp += r.selected.filter(x => !r.expected.includes(x)).length
    fn += r.expected.filter(x => !r.selected.includes(x)).length
  }
  const total = rows.length * plans.length
  const skipped = total - tp - fp
  return { commits: rows.length, total, skipped, reduction: ratio(skipped, total), tp, fp, fn,
    tn: skipped - fn, precision: ratio(tp, tp + fp), recall: ratio(tp, tp + fn) }
}
try {
  mkdirSync(plansDir)
  execFileSync('git', ['clone', '--quiet', '--no-checkout', '--no-hardlinks', mall, repoDir])
  const tip = git('rev-parse', '2adee59')
  const planMeta = {}
  for (const [name, path] of Object.entries(registry)) {
    const raw = readFileSync(join('runs', path))
    const plan = JSON.parse(raw)
    if (plan.revision !== tip || plan.cases.length !== 1) throw Error('Unexpected plan revision or size')
    planMeta[name] = { path, sha256: sha(raw), entry: plan.cases[0].path, refs: plan.cases[0].citations }
    writeFileSync(join(plansDir, name + '.json'), raw)
  }
  const history = []
  const commits = git('rev-list', '--reverse', '--first-parent', '346e989^..' + tip).split('\n')
  for (const revision of commits) {
    git('checkout', '--quiet', '--detach', revision)
    const base = git('rev-parse', 'HEAD^')
    const result = analyze({ base })
    if (result.totalPlans !== plans.length) throw Error('Incomplete suite')
    const [expected, rationale] = labels[revision.slice(0, 7)] || [[], 'No scenario-specific changes']
    const added = git('diff', '--diff-filter=A', '--name-only', base, 'HEAD').split('\n')
      .filter(path => /^src\/(merchant|platform)\/pages\/.+Page\.tsx$/.test(path))
    const newlyUncovered = added.filter(path => path !== 'src/merchant/pages/RegisterPage.tsx')
    // Independent structural reference check on the committed blobs.
    const tree = new Set(git('ls-tree', '-r', '--name-only', 'HEAD').split('\n'))
    const lengths = new Map()
    const invalid = []
    for (const [key, { refs }] of Object.entries(planMeta)) {
      for (const ref of new Set(refs)) {
        const [path, n] = ref.split(':')
        if (tree.has(path) && !lengths.has(path)) {
          const raw = execFileSync('git', ['-C', repoDir, 'show', 'HEAD:' + path], { encoding: 'utf8' })
          lengths.set(path, raw.split('\n').length)
        }
        if (!tree.has(path) || +n > lengths.get(path)) invalid.push(key + '@' + ref)
      }
    }
    const broken = result.brokenCitations.map(r => r.plan.slice(0, -5) + '@' + r.citation)
    history.push({ revision, base, subject: git('show', '-s', '--format=%s'), changedFiles: result.changedFiles.length,
      expected, rationale, selected: planNames(result.affectedPlans), invalid: invalid.length,
      detected: invalid.filter(ref => broken.includes(ref)).length, reported: broken.length,
      uncoveredCount: result.uncoveredPages.length, newlyUncovered, flaggedAdditions: added.filter(p => result.uncoveredPages.includes(p)) })
  }
  const baseline = analyze({ files: '' })
  if (baseline.brokenCitations.length) throw Error('Unexpected broken tip references')
  const probes = []
  const register = 'src/merchant/pages/RegisterPage.tsx'
  const router = 'src/merchant/router.tsx'
  const login = 'src/platform/pages/LoginPage.tsx'
  function probe(kind, path, line, oldText, newText, expected) {
    const full = join(repoDir, path)
    const original = readFileSync(full, 'utf8')
    if (line && !original.split('\n')[line - 1].includes(oldText)) throw Error('Invalid probe location')
    const refs = Object.entries(planMeta).flatMap(([name, { refs }]) => [...new Set(refs)]
      .filter(ref => ref.startsWith(path + ':') && (!line || ref === path + ':' + line)).map(ref => name + '@' + ref))
    if (kind === 'delete') rmSync(full)
    else if (kind === 'truncate') writeFileSync(full, original.split('\n').slice(0, 10).join('\n'))
    else {
      const lines = original.split('\n')
      lines[line - 1] = lines[line - 1].replace(oldText, newText)
      writeFileSync(full, lines.join('\n'))
    }
    const result = analyze({ base: tip })
    const broken = result.brokenCitations.map(r => r.plan.slice(0, -5) + '@' + r.citation)
    probes.push({ kind, path, line, oldText, newText, expected, selected: planNames(result.affectedPlans),
      invalidated: refs, detected: refs.filter(ref => broken.includes(ref)) })
    git('restore', '--', path)
  }
  probe('utility', 'src/shared/reviewMedia.ts', 4, '附件不限', '所有附件', [])
  probe('label', register, 108, '获取验证码', '发送短信', ['register'])
  probe('id', register, 103, 'reg-phone', 'new-phone', ['register'])
  probe('route', router, 101, '/merchant/register', '/merchant/join', ['register'])
  probe('delete', login, null, null, null, ['platform', 'invite'])
  probe('truncate', register, null, null, null, ['register'])
  const total = (field, rows = history) => rows.reduce((n, r) => n + r[field], 0)
  const summary = {
    all: metrics(history), unrelated: metrics(history.filter(r => !r.expected.length)),
    related: metrics(history.filter(r => r.expected.length)),
    historicalStructural: { invalid: total('invalid'), detected: total('detected'), reported: total('reported') },
    newPages: { uncovered: history.flatMap(r => r.newlyUncovered).length,
      flagged: history.flatMap(r => r.flaggedAdditions).length,
      correct: history.reduce((n, r) => n + r.flaggedAdditions.filter(p => r.newlyUncovered.includes(p)).length, 0) },
    synthetic: metrics(probes),
    syntheticCitations: Object.fromEntries(['semantic', 'structural'].map(type => {
      const group = probes.filter(p => type === 'structural' ? ['delete', 'truncate'].includes(p.kind) : ['id', 'route', 'label'].includes(p.kind))
      const invalid = group.flatMap(p => p.invalidated).length
      const detected = group.flatMap(p => p.detected).length
      return [type, { invalid, detected, rate: ratio(detected, invalid) }]
    })),
  }
  console.log(summary)
  writeFileSync(output, JSON.stringify({ tip, planMeta, summary, history, probes, tipUncovered: baseline.uncoveredPages }, null, 2) + '\n')
} finally {
  rmSync(work, { recursive: true, force: true })
}
