import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import type { VerificationPlan } from './schemas.ts'
import { inferFileRoute, repository } from './source.ts'

export interface BrokenCitation {
  plan: string
  citation: string
  reason: string
}

export interface AffectedPlan {
  plan: string
  touched: string[]
}

export interface ImpactPlanEntry {
  plan: string
  intent: string
  revision: string | null
  drifted: boolean
  citedFiles: string[]
  broken: BrokenCitation[]
  touched: string[]
}

export interface ImpactReport {
  revision: string
  snapshot: string
  totalPlans: number
  changedFiles: string[]
  affectedPlans: AffectedPlan[]
  brokenCitations: BrokenCitation[]
  uncoveredPages: string[]
  plans: ImpactPlanEntry[]
}

function listJsonFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    const st = statSync(full)
    if (st.isDirectory()) out.push(...listJsonFiles(full))
    else if (entry.endsWith('.json')) out.push(full)
  }
  return out.sort()
}

function trackedLineCounts(repoDir: string): Map<string, number> {
  const root = realpathSync(repoDir)
  const files = execFileSync('git', ['-C', root, 'ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean)
  const counts = new Map<string, number>()
  for (const name of files) {
    try {
      const text = readFileSync(join(root, name), 'utf8')
      counts.set(name, text.split(/\r?\n/).length)
    } catch {
      // Unreadable/missing working-tree file
    }
  }
  return counts
}

function diffFiles(repoDir: string, base: string): string[] {
  const root = realpathSync(repoDir)
  const out = execFileSync('git', ['-C', root, 'diff', '--name-only', base], { encoding: 'utf8' })
  return [
    ...new Set(
      out
        .split(/\r?\n/)
        .map(s => s.trim())
        .filter(Boolean),
    ),
  ]
}

export function analyzeImpact({
  repoDir,
  plansDir,
  base,
  files,
}: {
  repoDir: string
  plansDir: string
  base?: string
  files?: string
}): ImpactReport {
  const repo = repository(repoDir)
  const lineCounts = trackedLineCounts(repoDir)
  const changed = files
    ? files
        .split(',')
        .map(s => s.trim())
        .filter(Boolean)
    : base
      ? diffFiles(repoDir, base)
      : []
  const changedSet = new Set(changed)

  const plans: ImpactPlanEntry[] = []
  const citedAll = new Set<string>()
  const brokenCitations: BrokenCitation[] = []
  const affectedPlans: AffectedPlan[] = []

  for (const full of listJsonFiles(plansDir)) {
    let plan: VerificationPlan
    try {
      plan = JSON.parse(readFileSync(full, 'utf8')) as VerificationPlan
    } catch {
      continue
    }
    if (plan?.version !== 1 || !Array.isArray(plan.cases)) continue
    const relPlan = relative(plansDir, full)
    const citations = [...new Set(plan.cases.flatMap(c => c.citations || []))]
    const citedFiles = new Set<string>()
    const broken: BrokenCitation[] = []

    for (const ref of citations) {
      const idx = ref.lastIndexOf(':')
      const file = idx > 0 ? ref.slice(0, idx) : ref
      const line = idx > 0 ? Number(ref.slice(idx + 1)) : 1
      citedFiles.add(file)
      citedAll.add(file)
      const total = lineCounts.get(file)
      if (!total) broken.push({ plan: relPlan, citation: ref, reason: 'file_missing' })
      else if (!Number.isInteger(line) || line < 1 || line > total) {
        broken.push({ plan: relPlan, citation: ref, reason: `line_out_of_range(max=${total})` })
      }
    }

    const touched = [...citedFiles].filter(f => changedSet.has(f))
    const entry: ImpactPlanEntry = {
      plan: relPlan,
      intent: plan.intent,
      revision: plan.revision || null,
      drifted: Boolean(plan.snapshot && plan.snapshot !== repo.snapshot),
      citedFiles: [...citedFiles],
      broken,
      touched,
    }
    plans.push(entry)
    brokenCitations.push(...broken)
    if (touched.length) affectedPlans.push({ plan: relPlan, touched })
  }

  // Repo -> Registry coverage check: highlight page modules (explicit pages/views or file-system routes) with zero covering plans.
  const pagePattern = /(?:^|\/)(?:pages|views)\/[^/]+\.(?:[jt]sx?|vue|svelte)$/i
  const uncoveredPages = [...lineCounts.keys()]
    .filter(f => (pagePattern.test(f) || Boolean(inferFileRoute(f))) && !citedAll.has(f))
    .sort()

  return {
    revision: repo.revision,
    snapshot: repo.snapshot,
    totalPlans: plans.length,
    changedFiles: changed,
    affectedPlans,
    brokenCitations,
    uncoveredPages,
    plans,
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const { values: opts } = parseArgs({
    options: {
      repo: { type: 'string' },
      plans: { type: 'string' },
      base: { type: 'string' },
      files: { type: 'string' },
      strict: { type: 'boolean' },
    },
  })
  if (!opts.repo || !opts.plans) {
    throw Error('Provide --repo DIR --plans DIR [--base GIT_REF | --files f1,f2] [--strict]')
  }
  const report = analyzeImpact({
    repoDir: opts.repo,
    plansDir: opts.plans,
    base: opts.base,
    files: opts.files,
  })
  console.log(JSON.stringify(report, null, 2))
  if (opts.strict && report.brokenCitations.length) process.exitCode = 1
}
