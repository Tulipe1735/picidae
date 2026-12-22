import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

const REDACTED = '[REDACTED]'
const SENSITIVE_KEY =
  /(?:^|[-_])token$|api[-_]?key|auth[-_]?token|access[-_]?token|refresh[-_]?token|bearer|secret|password|passwd|credential|authorization|cookie|private[-_]?key/i

export interface AuditEvent {
  seq?: number
  at: string
  phase: 'model' | 'grounding' | 'generate' | 'replay' | 'cli' | 'oracle' | string
  kind: string
  data?: unknown
}

export interface AuditSink {
  record: (event: Omit<AuditEvent, 'seq' | 'at'> & { at?: string }) => AuditEvent
  readonly filePath: string
}

export function redactUrl(raw: string): string {
  try {
    const url = new URL(raw)
    if (url.username || url.password) {
      url.username = REDACTED
      url.password = REDACTED
    }
    const base = `${url.protocol}//${url.username ? `${REDACTED}@` : ''}${url.host}${url.pathname}`
    const query = url.search ? `?${REDACTED}` : ''
    const hash = url.hash ? `#${REDACTED}` : ''
    return base + query + hash
  } catch {
    return raw
  }
}

export function redactText(text: string): string {
  return text
    .replace(/\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{6,}/gi, `$1 ${REDACTED}`)
    .replace(/\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{12,}|AIza[0-9A-Za-z_-]{20,})\b/g, REDACTED)
    .replace(/https?:\/\/[^\s"'<>]+/gi, match => redactUrl(match))
}

export function redactValue(value: unknown, seen = new WeakSet<object>()): unknown {
  if (value === null || value === undefined) return value
  if (typeof value === 'string') return redactText(value)
  if (typeof value !== 'object') return value
  if (Buffer.isBuffer(value)) return `<Buffer ${value.length} bytes>`
  if (seen.has(value)) return '[Circular]'
  seen.add(value)
  if (Array.isArray(value)) return value.map(item => redactValue(item, seen))
  const out: Record<string, unknown> = {}
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY.test(key)) {
      out[key] = REDACTED
    } else {
      out[key] = redactValue(val, seen)
    }
  }
  return out
}

export function createAuditLog(filePath: string): AuditSink {
  let seq = 0
  mkdirSync(dirname(filePath), { recursive: true })
  return {
    filePath,
    record(event) {
      seq++
      const entry: AuditEvent = {
        seq,
        at: event.at ?? new Date().toISOString(),
        phase: event.phase,
        kind: event.kind,
        ...(event.data !== undefined ? { data: redactValue(event.data) } : {}),
      }
      // Fail-closed: let write errors propagate rather than silently dropping audit records.
      appendFileSync(filePath, JSON.stringify(entry) + '\n')
      return entry
    },
  }
}
