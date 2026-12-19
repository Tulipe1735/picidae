import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join, parse, posix } from 'node:path'

export const sha = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex')

const code = /\.(?:[cm]?[jt]sx?|svelte|vue|html?|py|rb|go|php|rs|kt|java|cs|swift|dart|scala|ex|lua)$/i
const excluded =
  /(^|\/)(?:\.|docs?\/|wiki\/|vendor\/|bower_components\/|node_modules\/|build\/|dist\/|__tests__\/|tests?\/|fixtures?\/|coverage\/|playwright\/|cypress\/|e2e\/)|\.(?:spec|test|e2e|min)\./i
const hasCjk = /[\u4e00-\u9fff]/
const controlLine =
  /(?:\bid=|\bhtmlFor=|\blabel=|aria-label=|placeholder=|contenteditable|\bname=|\bto=|href=|\bpath\s*[:=]|\broute\s*\(|<(?:button|a|input|select|textarea|checkbox|link|label)\b)/i
const openTag = /<(button|a|link|label)\b/i

export interface SourceFileEntry {
  name: string
  hash: string
  lines: string[]
}

export interface SearchResult {
  file: string
  score: number
  hits: string[]
}

export interface ReadExcerpt {
  file: string
  hash: string
  lines: string[]
}

export interface BindingRow {
  file: string
  line: number
  text: string
}

export interface ControlInventoryItem {
  target: string
  kind: 'input' | 'action' | 'any'
  file: string
  line: number
  route: string | null
}

export interface RepoInventory {
  routes: Map<string, string>
  controls: ControlInventoryItem[]
}

export interface Repository {
  snapshot: string
  revision: string
  count: number
  search: (queries: string[], trigger?: string) => SearchResult[]
  read: (name: string, line: number) => ReadExcerpt
  bindings: (name: string) => BindingRow[]
  inventory: () => RepoInventory
}

interface PathAliasRule {
  prefix: string
  suffix: string
  targets: string[]
}

function stripJsonComments(raw: string): string {
  return raw
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/.*$/gm, '$1')
    .replace(/,\s*([}\]])/g, '$1')
}

function loadTsPathAliases(root: string, workspacePrefix: string): PathAliasRule[] {
  const dir = workspacePrefix ? join(root, workspacePrefix) : root
  for (const configName of ['tsconfig.json', 'jsconfig.json']) {
    const file = join(dir, configName)
    if (!existsSync(file)) continue
    try {
      const parsed = JSON.parse(stripJsonComments(readFileSync(file, 'utf8'))) as {
        compilerOptions?: { baseUrl?: string; paths?: Record<string, string[]> }
      }
      const opts = parsed?.compilerOptions
      if (!opts?.paths) return []
      const base = opts.baseUrl ? posix.normalize(posix.join(workspacePrefix, opts.baseUrl)) : workspacePrefix
      const rules: PathAliasRule[] = []
      for (const [pattern, rawTargets] of Object.entries(opts.paths)) {
        if (!Array.isArray(rawTargets)) continue
        const star = pattern.indexOf('*')
        const prefix = star >= 0 ? pattern.slice(0, star) : pattern
        const suffix = star >= 0 ? pattern.slice(star + 1) : ''
        const targets = rawTargets
          .filter((t): t is string => typeof t === 'string')
          .map(t => posix.normalize(posix.join(base, t)).replace(/^\.\//, ''))
        if (targets.length) rules.push({ prefix, suffix, targets })
      }
      return rules
    } catch {
      return []
    }
  }
  return []
}

export function inferFileRoute(file: string): string | null {
  const norm = file.replace(/\\/g, '/')
  // Next.js App Router (single repo or monorepo apps/<name>/): (apps/X/)?(src/)?app/.../page.(tsx|jsx|ts|js)
  const appMatch = norm.match(/^(?:apps\/[^/]+\/)?(?:src\/)?app\/(?:(.+)\/)?page\.[jt]sx?$/i)
  if (appMatch) {
    const raw = appMatch[1] || ''
    const parts = raw
      .split('/')
      .filter(
        (seg, idx) => seg && !/^\([^)]+\)$/.test(seg) && !seg.startsWith('@') && !(idx === 0 && seg.includes('.')),
      )
    return '/' + parts.join('/')
  }
  // Next.js Pages Router / Nuxt: (apps/X/)?(src/)?pages/... (excluding api/ and _app/_document/_error)
  const pagesMatch = norm.match(/^(?:apps\/[^/]+\/)?(?:src\/)?pages\/(.+)\.(?:[jt]sx?|vue|svelte)$/i)
  if (pagesMatch) {
    const raw = pagesMatch[1]
    if (raw.startsWith('api/') || raw.split('/').some(seg => seg.startsWith('_'))) return null
    const clean = raw.replace(/(?:^|\/)index$/i, '')
    return '/' + clean
  }
  return null
}

export function repository(folder: string, { subdir }: { subdir?: string } = {}): Repository {
  const root = realpathSync(folder)
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  const cleanSubdir = subdir && subdir !== '.' ? subdir.replace(/^\/+|\/+$/g, '') : ''
  const files: SourceFileEntry[] = []
  const locales: SourceFileEntry[] = []
  const labelsEn = new Map<string, BindingRow | null>()
  const lsArgs = cleanSubdir ? ['ls-files', '-z', '--', cleanSubdir] : ['ls-files', '-z']
  for (const name of git(...lsArgs)
    .split('\0')
    .sort()) {
    const locale = /(?:^|\/)locales\/en\/common\.json$/.test(name)
    if ((!code.test(name) && !locale) || excluded.test(name)) continue
    const file = join(root, name)
    const stat = lstatSync(file, { throwIfNoEntry: false })
    if (!stat?.isFile() || stat.size > 512000 || realpathSync(file) !== file) continue
    const body = readFileSync(file, 'utf8')
    const entry: SourceFileEntry = { name, hash: sha(body), lines: body.split(/\r?\n/) }
    if (!locale) files.push(entry)
    else {
      locales.push(entry)
      entry.lines.forEach((line, i) => {
        const key = line.match(/^\s*"([\w.-]+)"\s*:\s*"/)?.[1]
        if (key) {
          labelsEn.set(key, labelsEn.has(key) ? null : { file: name, line: i + 1, text: line.trim().slice(0, 180) })
        }
      })
    }
  }
  if (!files.length) throw Error('No tracked application code')
  const snapshot = sha(JSON.stringify([...files, ...locales].map(f => [f.name, f.hash])))
  const revision = git('rev-parse', 'HEAD').trim()

  function search(queries: string[], trigger = ''): SearchResult[] {
    const labels = new Set<string>()
    if (trigger) {
      for (const m of trigger.matchAll(/["“‘「『`]([^"”’」』`\n]{2,60})["”’」』`]/g)) {
        labels.add(m[1].trim())
      }
      for (const file of files) {
        for (const match of file.lines.join('\n').matchAll(/(["'\x60])([^<>"'\x60\n]{2,60})\1|>([^<>\n]{2,60})</g)) {
          const text = (match[2] ?? match[3]).trim()
          const minLen = hasCjk.test(text) ? 2 : 3
          if (text.length >= minLen && trigger.includes(text)) labels.add(text)
        }
      }
    }
    const terms = [...new Set([...queries, ...labels].map(q => q.toLowerCase().trim()).filter(Boolean))]
    if (!terms.length) return []
    const weights = new Map(
      terms.map(q => {
        const count = files.filter(f => f.lines.some(s => s.toLowerCase().includes(q))).length
        return [q, Math.log((files.length + 1) / (count + 1))]
      }),
    )
    const results: SearchResult[] = []
    for (const file of files) {
      const hits: Array<{ n: number; text: string; weight: number }> = []
      const matched = new Set<string>()
      for (const [index, line] of file.lines.entries()) {
        const lower = line.toLowerCase()
        const found = terms.filter(q => lower.includes(q))
        if (!found.length) continue
        for (const term of found) matched.add(term)
        hits.push({
          n: index + 1,
          text: line.trim().slice(0, 180),
          weight: Math.max(...found.map(t => weights.get(t) ?? 0)),
        })
      }
      const nameScore = terms.filter(q => file.name.toLowerCase().includes(q)).length
      if (!nameScore && !hits.length) continue
      hits.sort((a, b) => b.weight - a.weight)
      const score = [...matched].reduce((n, t) => n + (weights.get(t) ?? 0), 0) + nameScore * 3
      results.push({ file: file.name, score, hits: hits.slice(0, 2).map(h => h.n + ' ' + h.text) })
    }
    return results.sort((a, b) => b.score - a.score).slice(0, 10)
  }

  function read(name: string, line: number): ReadExcerpt {
    const file = byName.get(name)
    if (!file || line < 1 || line > file.lines.length) throw Error('Choose a search result and an existing line')
    const start = Math.max(0, line - 10)
    const lines = file.lines.slice(start, line + 9).map((s, i) => i + start + 1 + ' ' + s.trim().slice(0, 220))
    return { file: name, hash: file.hash, lines }
  }

  const byName = new Map([...files, ...locales].map(f => [f.name, f]))
  const parents = new Map<string, Set<string>>()
  const children = new Map<string, Set<string>>()
  const aliasCache = new Map<string, PathAliasRule[]>()
  let indexed = false

  function workspaceAliases(workspace: string): PathAliasRule[] {
    if (!aliasCache.has(workspace)) aliasCache.set(workspace, loadTsPathAliases(root, workspace))
    return aliasCache.get(workspace)!
  }

  function resolveImport(owner: string, spec: string): string | undefined {
    const workspace = owner.match(/^(?:apps|packages)\/[^/]+\//)?.[0] || ''
    const roots = [workspace + 'src/', workspace]
    const paths: string[] = []
    if (spec.startsWith('.')) {
      paths.push(posix.normalize(join(dirname(owner), spec).replace(/\\/g, '/')))
    } else {
      for (const rule of workspaceAliases(workspace)) {
        if (
          spec.startsWith(rule.prefix) &&
          spec.endsWith(rule.suffix) &&
          spec.length >= rule.prefix.length + rule.suffix.length
        ) {
          const captured = spec.slice(rule.prefix.length, spec.length - rule.suffix.length)
          for (const target of rule.targets) {
            paths.push(target.includes('*') ? target.replace('*', captured) : target)
          }
        }
      }
      // Resolve within the importing workspace first, never by a global suffix match.
      const local = spec.replace(/^[@~]\/?/, '')
      for (const rootPrefix of roots) {
        if (spec.startsWith('~/')) paths.push(rootPrefix + 'modules/' + local)
        paths.push(rootPrefix + local)
      }
      const scoped = spec.match(/^@[^/]+\/([^/]+)(.*)$/)
      if (scoped) {
        const [, pkg, rest] = scoped
        paths.push('packages/' + pkg + '/src' + rest, 'packages/' + pkg + rest)
      }
    }
    for (const candidate of paths) {
      if (byName.has(candidate)) return candidate
      for (const ext of ['.tsx', '.jsx', '.ts', '.js', '.vue', '.svelte']) {
        if (byName.has(candidate + ext)) return candidate + ext
        if (byName.has(candidate + '/index' + ext)) return candidate + '/index' + ext
      }
    }
    return undefined
  }

  function indexImports() {
    if (indexed) return
    const imports = /(?:^\s*(?:import|export)\s+(?!type\b)[\w$*,\s{}]+?\s+from\s*|\bimport\s*\(\s*)["']([^"'\n]+)["']/gm
    for (const f of files) {
      if (!/\.(?:[jt]sx?|svelte|vue)$/.test(f.name)) continue
      for (const [, spec] of f.lines.join('\n').matchAll(imports)) {
        const child = resolveImport(f.name, spec)
        if (!child) continue
        if (!parents.has(child)) parents.set(child, new Set())
        parents.get(child)!.add(f.name)
        if (!children.has(f.name)) children.set(f.name, new Set())
        children.get(f.name)!.add(child)
      }
    }
    indexed = true
  }

  function bindings(name: string): BindingRow[] {
    if (!byName.has(name)) return []
    indexImports()
    const routes = new Map<string, BindingRow>()
    const controls = new Map<string, BindingRow & { priority: number }>()
    function route(file: string, line: number, text: string) {
      routes.set(file + ':' + line, { file, line, text })
    }
    function ancestors(file: string, depth: number, visited: Map<string, number>) {
      if (visited.has(file) && visited.get(file)! <= depth) return
      visited.set(file, depth)
      const path = inferFileRoute(file)
      if (path) route(file, 1, `// route path: ${path}`)
      if (depth === 3 || path) return
      const names = new Set([parse(file).name])
      for (const line of byName.get(file)!.lines) {
        const id = line.match(/\bexport\s+(?:default\s+)?(?:async\s+)?(?:function|class|const)\s+([\w$]+)/)
        if (id) names.add(id[1])
      }
      for (const parent of parents.get(file) || []) {
        const lines = byName.get(parent)!.lines
        lines.forEach((line, i) => {
          if (/^\s*import\s/.test(line) || !line.match(/[\w$-]+/g)?.some(token => names.has(token))) return
          const inlineImport = /\bimport\s*\(/.test(line)
          for (let j = i; j >= (inlineImport ? i : Math.max(0, i - 40)); j--) {
            if (/\bpath\s*[:=]|\broute\s*\(/i.test(lines[j])) {
              route(parent, j + 1, lines[j].trim().slice(0, 180))
              break
            }
          }
        })
        ancestors(parent, depth + 1, visited)
      }
    }
    ancestors(name, 0, new Map())

    function collect(file: string) {
      const lines = byName.get(file)!.lines
      function add(i: number, priority: number) {
        const key = file + ':' + (i + 1)
        const text = lines[i]
          .trim()
          .replace(/className="[^"]*"/g, '')
          .slice(0, 220)
        if (text && (controls.get(key)?.priority ?? Infinity) > priority) {
          controls.set(key, { file, line: i + 1, text, priority })
          // Some form libraries translate a field name when no label is supplied.
          for (const [, token] of text.matchAll(/(?:\bt\(|\bname=)["']([\w.-]+)["']/g)) {
            const label = labelsEn.get(token)
            if (label) controls.set(label.file + ':' + label.line, { ...label, priority })
          }
        }
      }
      lines.forEach((s, i) => {
        const submit = /\btype=["']submit["']/.test(s)
        if (!submit && !controlLine.test(s)) return
        const priority = submit ? 0 : 1
        add(i, priority)
        const tag = s.match(openTag)?.[1] || (submit ? 'button' : '')
        if (!tag || /\/>\s*$/.test(s)) return
        const close = new RegExp(`</${tag}\\b`, 'i')
        if (close.test(s)) return
        for (let j = i + 1; j <= i + (submit ? 6 : 3) && j < lines.length; j++) {
          if (close.test(lines[j])) break
          add(j, priority)
          if (submit && /\/>\s*$/.test(lines[j])) break
        }
      })
    }

    // A page-client wrapper is transparent to the two UI levels below it.
    const queue: Array<[string, number]> = [[name, 0]]
    const visited = new Set<string>()
    for (const [file, depth] of queue) {
      if (visited.has(file)) continue
      visited.add(file)
      collect(file)
      if (depth >= 2) continue
      for (const child of children.get(file) || []) {
        if (!/\.(?:[jt]sx|vue|svelte)$/.test(child) || inferFileRoute(child)) continue
        const wrapper = file === name && Boolean(inferFileRoute(file)) && /\/page-client\.[jt]sx$/.test(child)
        queue.push([child, depth + (wrapper ? 0 : 1)])
      }
    }
    const ranked = [...controls.values()].sort((a, b) => a.priority - b.priority)
    return [...routes.values(), ...ranked.map(({ file, line, text }) => ({ file, line, text }))].slice(0, 52)
  }

  function inventory(): RepoInventory {
    const routes = new Map<string, string>()
    const controls: ControlInventoryItem[] = []
    const seen = new Set<string>()

    function addControl(
      target: string,
      kind: 'input' | 'action' | 'any',
      file: string,
      line: number,
      route: string | null,
    ) {
      const clean = String(target || '').trim()
      if (!clean) return
      const key = `${file}:${kind}:${clean}`
      if (seen.has(key)) return
      seen.add(key)
      controls.push({ target: clean, kind, file, line, route })
    }

    for (const f of files) {
      if (!/\.(?:[cm]?[jt]sx?|html?|vue|svelte)$/i.test(f.name)) continue
      const route = inferFileRoute(f.name)
      if (route) routes.set(route, f.name)
      for (let i = 0; i < f.lines.length; i++) {
        const s = f.lines[i]
        for (const m of s.matchAll(/\bpath\s*[:=]\s*["'](\/[^"'\s]*)["']/g)) {
          routes.set(m[1], f.name)
        }
        const isInput = /<(?:input|textarea|select)\b/i.test(s)
        const isButton = /<(?:button|a|Link)\b/i.test(s)
        const kind: 'input' | 'action' | 'any' = isInput ? 'input' : isButton ? 'action' : 'any'
        for (const m of s.matchAll(/\bid=["']([\w-]+)["']/g)) {
          addControl('#' + m[1], kind, f.name, i + 1, route)
        }
        for (const m of s.matchAll(/(?:aria-label|placeholder|label)=["']([^"'\n]{1,60})["']/gi)) {
          addControl(m[1], kind, f.name, i + 1, route)
        }
        for (const m of s.matchAll(/<(?:button|a|Link)\b[^>]*>([^<>{}\n]{1,60})<\/(?:button|a|Link)>/gi)) {
          addControl(m[1], 'action', f.name, i + 1, route)
        }
        for (const m of s.matchAll(/<label\b[^>]*>([^<>{}\n]{1,60})(?:<input|<\/label>)/gi)) {
          addControl(m[1], 'input', f.name, i + 1, route)
        }
      }
    }
    return { routes, controls }
  }

  return { snapshot, revision, count: files.length, search, read, bindings, inventory }
}
