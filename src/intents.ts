import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, dirname, join, relative } from 'node:path'
import type { AffectedPlan, BrokenCitation, ImpactReport } from './impact.ts'
import { analyzeImpact } from './impact.ts'
import { readPlan } from './plans.ts'
import type { VerificationPlan } from './schemas.ts'
import type { BindingRow } from './source.ts'
import { inferFileRoute, repository } from './source.ts'

export interface IntentEntry {
  id: string
  title: string
  meta: Record<string, string>
  intent: string
  hash: string
  line: number
}

export interface ReconcileItem {
  status: 'MISSING_PLAN' | 'INTENT_EVOLVED' | 'PLAN_STALE' | 'AFFECTED' | 'UP_TO_DATE'
  id: string
  title: string
  target: string
  file?: string
  previousHash?: string | null
  intentHash: string
  brokenCitations?: BrokenCitation[]
  changedFiles?: string[]
  action: 'generate' | 'resync_plan' | 'heal_steps' | 'rerun' | 'none'
}

export interface OrphanPlan {
  status: 'ORPHAN_PLAN'
  id: string
  file: string
  reason: string
}

export interface UncoveredSurface {
  status: 'UNCOVERED_SURFACE'
  file: string
  route: string | null
  action: 'grill'
}

export interface ReconcileResult {
  counts: {
    totalIntents: number
    upToDate: number
    missingPlan: number
    intentEvolved: number
    planStale: number
    affected: number
    orphanPlans: number
    uncoveredSurfaces: number
  }
  items: ReconcileItem[]
  orphanPlans: OrphanPlan[]
  uncoveredSurfaces: UncoveredSurface[]
}

export function normalizeIntent(text: string): string {
  return String(text || '')
    .replace(/\s+/g, ' ')
    .trim()
}

export function intentHash(text: string): string {
  return createHash('sha256').update(normalizeIntent(text)).digest('hex').slice(0, 16)
}

export function parseIntentCatalog(markdown: string): IntentEntry[] {
  const lines = String(markdown || '').split(/\r?\n/)
  const entries: IntentEntry[] = []
  const seen = new Set<string>()
  let current: {
    id: string
    title: string
    meta: Record<string, string>
    body: string[]
    line: number
    readingMeta: boolean
  } | null = null

  function flush() {
    if (!current) return
    const intent = current.body.join('\n').trim()
    if (!intent) throw Error(`Intent [${current.id}] has empty description`)
    entries.push({
      id: current.id,
      title: current.title,
      meta: current.meta,
      intent,
      hash: intentHash(intent),
      line: current.line,
    })
    current = null
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const heading = line.match(/^##\s+\[([a-zA-Z0-9._-]+)\]\s*(.*)$/)
    if (heading) {
      flush()
      const id = heading[1].trim()
      if (id === '.' || id === '..') throw Error(`Invalid intent id: ${id}`)
      if (seen.has(id)) throw Error(`Duplicate intent id: ${id}`)
      seen.add(id)
      current = { id, title: heading[2].trim() || id, meta: {}, body: [], line: i + 1, readingMeta: true }
      continue
    }
    if (!current) continue
    if (current.readingMeta) {
      const metaMatch = line.match(/^\s*-\s+([a-zA-Z][\w-]*)\s*:\s*(.+)$/)
      if (metaMatch) {
        current.meta[metaMatch[1].toLowerCase()] = metaMatch[2].trim()
        continue
      }
      if (!line.trim()) {
        if (Object.keys(current.meta).length) current.readingMeta = false
        continue
      }
      current.readingMeta = false
    }
    current.body.push(line)
  }
  flush()
  return entries
}

export function formatIntentEntry({
  id,
  title,
  meta = {},
  intent,
}: {
  id: string
  title?: string
  meta?: Record<string, unknown>
  intent: string
}): string {
  const lines = [`## [${id}] ${title || id}`]
  for (const [key, value] of Object.entries(meta)) {
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      lines.push(`- ${key}: ${value}`)
    }
  }
  lines.push('', intent.trim())
  return lines.join('\n')
}

export function upsertIntentEntry(
  markdown: string,
  entry: { id: string; title?: string; meta?: Record<string, unknown>; intent: string },
): string {
  const formatted = formatIntentEntry(entry)
  const source = String(markdown || '').trimEnd()
  if (!source) return `# Verification Intents\n\n${formatted}\n`
  const escaped = entry.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const section = new RegExp(`^##\\s+\\[${escaped}\\][^\\n]*\\n[\\s\\S]*?(?=^##\\s+\\[|$)`, 'm')
  if (section.test(source)) {
    return source.replace(section, formatted + '\n\n').trimEnd() + '\n'
  }
  return `${source}\n\n${formatted}\n`
}

function listPlanFiles(plansDir?: string): string[] {
  if (!plansDir || !existsSync(plansDir)) return []
  const out: string[] = []
  for (const name of readdirSync(plansDir).sort()) {
    const full = join(plansDir, name)
    const st = statSync(full)
    if (st.isDirectory()) out.push(...listPlanFiles(full))
    else if (name.endsWith('.json')) out.push(full)
  }
  return out
}

export function reconcileIntents({
  repoDir,
  intentFile,
  plansDir,
  base,
}: {
  repoDir?: string
  intentFile?: string
  plansDir?: string
  base?: string
} = {}): ReconcileResult {
  const entries = intentFile && existsSync(intentFile) ? parseIntentCatalog(readFileSync(intentFile, 'utf8')) : []
  const byId = new Map(entries.map(e => [e.id, e]))

  const planFiles = listPlanFiles(plansDir)
  const plansById = new Map<
    string,
    { id: string; file: string; relFile: string; plan: VerificationPlan; storedHash: string | null }
  >()
  const orphanPlans: OrphanPlan[] = []
  for (const file of planFiles) {
    let plan: VerificationPlan
    try {
      plan = readPlan(file)
    } catch {
      continue
    }
    const split = basename(file) === 'bindings.json'
    const id = plan.intentId || (split ? basename(dirname(file)) : basename(file, '.json'))
    if (!split && basename(plansById.get(id)?.file || '') === 'bindings.json') continue
    const relFile = plansDir ? relative(plansDir, file) : file
    const record = {
      id,
      file,
      relFile,
      plan,
      storedHash: plan.intentHash || (plan.intent ? intentHash(plan.intent) : null),
    }
    plansById.set(id, record)
    if (entries.length && !byId.has(id)) {
      orphanPlans.push({ status: 'ORPHAN_PLAN', id, file, reason: 'Intent id removed from intent.md' })
    }
  }

  let impact: ImpactReport | null = null
  if (repoDir && plansDir && existsSync(plansDir) && planFiles.length) {
    try {
      impact = analyzeImpact({ repoDir, plansDir, base })
    } catch {
      impact = null
    }
  }
  const brokenByFile = new Map<string, BrokenCitation[]>()
  for (const b of impact?.brokenCitations || []) {
    if (!brokenByFile.has(b.plan)) brokenByFile.set(b.plan, [])
    brokenByFile.get(b.plan)!.push(b)
  }
  const affectedByFile = new Map<string, AffectedPlan>((impact?.affectedPlans || []).map(a => [a.plan, a]))

  const items: ReconcileItem[] = []
  for (const entry of entries) {
    const bound = plansById.get(entry.id)
    if (!bound) {
      items.push({
        status: 'MISSING_PLAN',
        id: entry.id,
        title: entry.title,
        target: entry.meta.target || 'web',
        intentHash: entry.hash,
        action: 'generate',
      })
      continue
    }
    if (bound.storedHash !== entry.hash) {
      items.push({
        status: 'INTENT_EVOLVED',
        id: entry.id,
        title: entry.title,
        target: entry.meta.target || 'web',
        file: bound.file,
        previousHash: bound.storedHash,
        intentHash: entry.hash,
        action: 'resync_plan',
      })
      continue
    }
    const broken = brokenByFile.get(bound.relFile) || []
    if (broken.length) {
      items.push({
        status: 'PLAN_STALE',
        id: entry.id,
        title: entry.title,
        target: entry.meta.target || 'web',
        file: bound.file,
        intentHash: entry.hash,
        brokenCitations: broken,
        action: 'heal_steps',
      })
      continue
    }
    const affected = affectedByFile.get(bound.relFile)
    if (affected) {
      items.push({
        status: 'AFFECTED',
        id: entry.id,
        title: entry.title,
        target: entry.meta.target || 'web',
        file: bound.file,
        intentHash: entry.hash,
        changedFiles: affected.touched,
        action: 'rerun',
      })
      continue
    }
    items.push({
      status: 'UP_TO_DATE',
      id: entry.id,
      title: entry.title,
      target: entry.meta.target || 'web',
      file: bound.file,
      intentHash: entry.hash,
      action: 'none',
    })
  }

  const uncoveredSurfaces: UncoveredSurface[] = (impact?.uncoveredPages || []).map(file => ({
    status: 'UNCOVERED_SURFACE',
    file,
    route: inferFileRoute(file),
    action: 'grill',
  }))

  const counts = {
    totalIntents: entries.length,
    upToDate: items.filter(i => i.status === 'UP_TO_DATE').length,
    missingPlan: items.filter(i => i.status === 'MISSING_PLAN').length,
    intentEvolved: items.filter(i => i.status === 'INTENT_EVOLVED').length,
    planStale: items.filter(i => i.status === 'PLAN_STALE').length,
    affected: items.filter(i => i.status === 'AFFECTED').length,
    orphanPlans: orphanPlans.length,
    uncoveredSurfaces: uncoveredSurfaces.length,
  }
  return { counts, items, orphanPlans, uncoveredSurfaces }
}

function extractControlsFromBindings(bindings: BindingRow[]): string[] {
  const controls = new Set<string>()
  for (const row of bindings) {
    for (const m of row.text.matchAll(/(?:aria-label|placeholder|label)=["']([^"'\n]{1,50})["']/gi)) {
      controls.add(m[1].trim())
    }
    for (const m of row.text.matchAll(/\bid=["']([\w-]+)["']/g)) {
      controls.add('#' + m[1])
    }
    for (const m of row.text.matchAll(/<(?:button|a|label)\b[^>]*>([^<>{}\n]{1,40})<\/(?:button|a|label)>/gi)) {
      const label = m[1].trim()
      if (label) controls.add(label)
    }
  }
  return [...controls].slice(0, 12)
}

// Anti-rubber-stamp grilling generator: extracts ONLY interface surfaces/controls or spec bullets,
// NEVER leaking implementation outcomes as default answers.
export function buildGrillingBrief({
  repoDir,
  specFile,
  intentFile,
  plansDir,
}: {
  repoDir?: string
  specFile?: string | null
  intentFile?: string
  plansDir?: string
} = {}) {
  const existing = intentFile && existsSync(intentFile) ? parseIntentCatalog(readFileSync(intentFile, 'utf8')) : []
  const coveredRoutes = new Set(existing.map(e => e.meta.route).filter(Boolean))
  const questions: Array<Record<string, unknown>> = []

  if (specFile && existsSync(specFile)) {
    const raw = readFileSync(specFile, 'utf8')
    const bullets = raw
      .split(/\r?\n/)
      .map(l => l.trim())
      .filter(l => /^(?:[-*+]|\d+\.)\s+\S/.test(l))
      .map(l => l.replace(/^(?:[-*+]|\d+\.)\s+/, '').trim())
      .slice(0, 12)
    questions.push({
      source: 'spec',
      file: specFile,
      rule: 'Spec-only extraction (zero implementation code read). Confirm observable outcomes and forbidden side effects.',
      candidates: bullets.map((text, idx) => ({
        suggestedId: `spec.req_${idx + 1}`,
        specText: text,
        questions: [
          '成功执行后，用户界面应该出现或改变什么可观察结果？（如有边界条件，请给出 1–2 组具体输入→输出样例，避免 > 与 >= 歧义）',
          '异常输入或取消操作时，应显示什么提示，是否禁止发送网络请求？',
          '有哪些必须恒成立的不变量（边界不为负、重复提交幂等、刷新/跨页往返持久化），以及需要在哪些次级页面做多点校验？',
        ],
      })),
    })
  }

  if (repoDir) {
    const repo = repository(repoDir)
    const impact =
      plansDir && existsSync(plansDir)
        ? (() => {
            try {
              return analyzeImpact({ repoDir, plansDir })
            } catch {
              return null
            }
          })()
        : null
    const candidates = impact?.uncoveredPages?.length
      ? impact.uncoveredPages.map(file => ({ file, route: inferFileRoute(file) }))
      : repo.search(['page', 'route', 'button', 'form']).map(r => ({
          file: r.file,
          route: inferFileRoute(r.file),
        }))
    const seenFiles = new Set<string>()
    for (const item of candidates) {
      if (seenFiles.has(item.file)) continue
      if (item.route && coveredRoutes.has(item.route)) continue
      seenFiles.add(item.file)
      const bindings = repo.bindings(item.file)
      const controls = extractControlsFromBindings(bindings)
      if (!controls.length && !item.route) continue
      const slug =
        (item.route || item.file)
          .replace(/[^a-zA-Z0-9]+/g, '.')
          .replace(/^\.+|\.+$/g, '')
          .toLowerCase() || 'surface'
      questions.push({
        source: 'interface_only',
        file: item.file,
        route: item.route || null,
        suggestedId: `ui.${slug}`,
        controls,
        rule: 'Interface-only surface scan: implementation logic intentionally omitted to prevent bug rationalization.',
        questions: [
          `页面 ${item.route || item.file} 暴露了控件 [${controls.join(', ') || '见界面'}]：主路径操作后用户应看到什么结果？（如有阈值/计算规则，请给 1–2 组明确输入→输出样例）`,
          '如果输入为空、格式非法或未授权，预期提示与网络行为（允许/禁止请求）是什么？',
          '是否存在必须恒成立的不变量（边界、幂等、往返持久化）或需要跳转其他页面二次确认的状态？',
        ],
      })
      if (questions.length >= 10) break
    }
  }

  return {
    existingIntents: existing.length,
    questions,
  }
}
