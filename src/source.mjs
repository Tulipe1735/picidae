import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { join, parse, dirname } from 'node:path'

export const sha = data => createHash('sha256').update(data).digest('hex')
const code = /\.(?:[cm]?[jt]sx?|svelte|vue|html?|py|rb|go|php|rs|kt|java|cs|swift|dart|scala|ex|lua)$/i
const excluded = /(^|\/)(?:\.|docs?\/|wiki\/|vendor\/|node_modules\/|build\/|dist\/|__tests__\/|tests?\/|fixtures?\/|coverage\/|playwright\/|cypress\/|e2e\/)|\.(?:spec|test|e2e|min)\./i
const hasCjk = /[\u4e00-\u9fff]/
const controlLine = /(?:\bid=|\bhtmlFor=|\blabel=|aria-label=|placeholder=|\bname=|\bto=|href=|\bpath\s*[:=]|\broute\s*\(|<(?:button|a|input|select|textarea|checkbox|link|label)\b)/i
const openTag = /<(button|a|link|label)\b/i

export function inferFileRoute(file) {
  const norm = file.replace(/\\/g, '/')
  // Next.js App Router (single repo or monorepo apps/<name>/): (apps/X/)?(src/)?app/.../page.(tsx|jsx|ts|js)
  const appMatch = norm.match(/^(?:apps\/[^/]+\/)?(?:src\/)?app\/(?:(.+)\/)?page\.[jt]sx?$/i)
  if (appMatch) {
    const raw = appMatch[1] || ''
    const parts = raw.split('/').filter((seg, idx) =>
      seg && !/^\([^)]+\)$/.test(seg) && !seg.startsWith('@') && !(idx === 0 && seg.includes('.')))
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

export function repository(folder) {
  const root = realpathSync(folder)
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  const files = []
  const locales = []
  const labelsEn = new Map()
  for (const name of git('ls-files', '-z').split('\0').sort()) {
    const locale = /(?:^|\/)locales\/en\/common\.json$/.test(name)
    if ((!code.test(name) && !locale) || excluded.test(name)) continue
    const file = join(root, name)
    const stat = lstatSync(file, { throwIfNoEntry: false })
    if (!stat?.isFile() || stat.size > 512000 || realpathSync(file) !== file) continue
    const body = readFileSync(file, 'utf8')
    const entry = { name, hash: sha(body), lines: body.split(/\r?\n/) }
    if (!locale) files.push(entry)
    else {
      locales.push(entry)
      entry.lines.forEach((line, i) => {
        const key = line.match(/^\s*"([\w.-]+)"\s*:\s*"/)?.[1]
        if (key) labelsEn.set(key, labelsEn.has(key) ? null : { file: name, line: i + 1, text: line.trim().slice(0, 180) })
      })
    }
  }
  if (!files.length) throw Error('No tracked application code')
  const snapshot = sha(JSON.stringify([...files, ...locales].map(f => [f.name, f.hash])))
  const revision = git('rev-parse', 'HEAD').trim()

  function search(queries, trigger = '') {
    const labels = new Set()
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
    const weights = new Map(terms.map(q => {
      const count = files.filter(f => f.lines.some(s => s.toLowerCase().includes(q))).length
      return [q, Math.log((files.length + 1) / (count + 1))]
    }))
    const results = []
    for (const file of files) {
      const hits = []
      const matched = new Set()
      for (const [index, line] of file.lines.entries()) {
        const lower = line.toLowerCase()
        const found = terms.filter(q => lower.includes(q))
        if (!found.length) continue
        for (const term of found) matched.add(term)
        hits.push({ n: index + 1, text: line.trim().slice(0, 180), weight: Math.max(...found.map(t => weights.get(t))) })
      }
      const nameScore = terms.filter(q => file.name.toLowerCase().includes(q)).length
      if (!nameScore && !hits.length) continue
      hits.sort((a, b) => b.weight - a.weight)
      const score = [...matched].reduce((n, t) => n + weights.get(t), 0) + nameScore * 3
      results.push({ file: file.name, score, hits: hits.slice(0, 2).map(h => h.n + ' ' + h.text) })
    }
    return results.sort((a, b) => b.score - a.score).slice(0, 10)
  }

  function read(name, line) {
    const file = byName.get(name)
    if (!file || line < 1 || line > file.lines.length) throw Error('Choose a search result and an existing line')
    const start = Math.max(0, line - 10)
    const lines = file.lines.slice(start, line + 9).map((s, i) => (i + start + 1) + ' ' + s.trim().slice(0, 220))
    return { file: name, hash: file.hash, lines }
  }

  const byName = new Map([...files, ...locales].map(f => [f.name, f]))
  const parents = new Map()
  const children = new Map()
  let indexed = false

  function resolveImport(owner, spec) {
    const workspace = owner.match(/^(?:apps|packages)\/[^/]+\//)?.[0] || ''
    const roots = [workspace + 'src/', workspace]
    const paths = []
    if (spec.startsWith('.')) paths.push(join(dirname(owner), spec))
    else {
      // Resolve within the importing workspace first, never by a global suffix match.
      const local = spec.replace(/^[@~]\/?/, '')
      for (const root of roots) {
        if (spec.startsWith('~/')) paths.push(root + 'modules/' + local)
        paths.push(root + local)
      }
      const scoped = spec.match(/^@[^/]+\/([^/]+)(.*)$/)
      if (scoped) {
        const [, pkg, rest] = scoped
        paths.push('packages/' + pkg + '/src' + rest, 'packages/' + pkg + rest)
      }
    }
    for (const path of paths) {
      if (byName.has(path)) return path
      for (const ext of ['.tsx', '.jsx', '.ts', '.js', '.vue', '.svelte']) {
        if (byName.has(path + ext)) return path + ext
        if (byName.has(path + '/index' + ext)) return path + '/index' + ext
      }
    }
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
        parents.get(child).add(f.name)
        if (!children.has(f.name)) children.set(f.name, new Set())
        children.get(f.name).add(child)
      }
    }
    indexed = true
  }

  function bindings(name) {
    if (!byName.has(name)) return []
    indexImports()
    const routes = new Map()
    const controls = new Map()
    function route(file, line, text) {
      routes.set(file + ':' + line, { file, line, text })
    }
    function ancestors(file, depth, visited) {
      if (visited.has(file) && visited.get(file) <= depth) return
      visited.set(file, depth)
      const path = inferFileRoute(file)
      if (path) route(file, 1, `// route path: ${path}`)
      if (depth === 3 || path) return
      const names = new Set([parse(file).name])
      for (const line of byName.get(file).lines) {
        const id = line.match(/\bexport\s+(?:default\s+)?(?:async\s+)?(?:function|class|const)\s+([\w$]+)/)
        if (id) names.add(id[1])
      }
      for (const parent of parents.get(file) || []) {
        const lines = byName.get(parent).lines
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

    function collect(file) {
      const lines = byName.get(file).lines
      function add(i, priority) {
        const key = file + ':' + (i + 1)
        const text = lines[i].trim().replace(/className="[^"]*"/g, '').slice(0, 220)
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
        const tag = s.match(openTag)?.[1] || (submit && 'button')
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
    const queue = [[name, 0]]
    const visited = new Set()
    for (const [file, depth] of queue) {
      if (visited.has(file)) continue
      visited.add(file)
      collect(file)
      if (depth >= 2) continue
      for (const child of children.get(file) || []) {
        if (!/\.(?:[jt]sx|vue|svelte)$/.test(child) || inferFileRoute(child)) continue
        const wrapper = file === name && inferFileRoute(file) && /\/page-client\.[jt]sx$/.test(child)
        queue.push([child, depth + (wrapper ? 0 : 1)])
      }
    }
    const ranked = [...controls.values()].sort((a, b) => a.priority - b.priority)
    return [...routes.values(), ...ranked.map(({ file, line, text }) => ({ file, line, text }))].slice(0, 52)
  }
  return { snapshot, revision, count: files.length, search, read, bindings }
}
