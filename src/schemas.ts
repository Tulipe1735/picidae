import { createHash } from 'node:crypto'
import type { Options as AjvOptions, ValidateFunction } from 'ajv'
import AjvModule from 'ajv'

export interface ExecutionContext {
  mode?: 'dist' | 'local' | 'origin' | 'desktop' | 'cdp'
  networkPolicy?: 'isolated' | 'local-only' | 'allow-origin'
  readOnly?: boolean
  allowUpload?: boolean
  allowedOrigin?: string
  constraints?: string[]
}

export function normalizeExecutionContext(ctx?: ExecutionContext | null): ExecutionContext | undefined {
  if (!ctx) return undefined
  const out: ExecutionContext = {}
  if (ctx.mode) out.mode = ctx.mode
  if (ctx.networkPolicy) out.networkPolicy = ctx.networkPolicy
  if (ctx.readOnly !== undefined) out.readOnly = Boolean(ctx.readOnly)
  if (ctx.allowUpload !== undefined) out.allowUpload = Boolean(ctx.allowUpload)
  if (ctx.allowedOrigin?.trim()) out.allowedOrigin = ctx.allowedOrigin.trim()
  if (ctx.constraints?.length) {
    const cleaned = [...new Set(ctx.constraints.map(c => c.trim()).filter(Boolean))].sort()
    if (cleaned.length) out.constraints = cleaned
  }
  return Object.keys(out).length ? out : undefined
}

export function executionContextHash(ctx?: ExecutionContext | null): string | null {
  const normalized = normalizeExecutionContext(ctx)
  if (!normalized) return null
  return createHash('sha256').update(JSON.stringify(normalized)).digest('hex').slice(0, 16)
}

export interface AjvInstance {
  compile: (schema: Record<string, unknown>) => ValidateFunction
  errorsText: (errors?: ValidateFunction['errors']) => string
}

export function createAjv(options?: AjvOptions): AjvInstance {
  const Ctor = ((AjvModule as any).default ?? AjvModule) as new (opts?: AjvOptions) => AjvInstance
  return new Ctor(options)
}

export type CheckKind =
  'meaning' | 'appears' | 'disappears' | 'absent' | 'exact' | 'path' | 'value' | 'checked' | 'request' | 'noRequest'
export type StepOp = 'click' | 'fill' | 'press' | 'select' | 'scroll' | 'wait' | 'upload'
export type CheckStatus = 'PASS' | 'FAIL' | 'REVIEW' | 'UNSURE'
export type RowStatus = 'PASS' | 'FAIL' | 'REVIEW' | 'BLOCKED'
export type TriageCategory = 'PASS' | 'APP_BUG' | 'PLAN_STALE' | 'INTENT_EVOLVED' | 'ENV_BLOCKED' | 'NEEDS_REVIEW'

export interface PlanCheck {
  kind: CheckKind
  target: string
  expected: string
  basis?: string
}

export interface EvaluatedCheck extends PlanCheck {
  status: CheckStatus
  actual: unknown
  quote?: string
}

export interface PlanStep {
  op: StepOp
  target?: string
  value?: string
  direction?: 'up' | 'down' | 'top' | 'bottom'
  timeoutMs?: number
}

export interface PlanCase {
  trigger?: string
  outcome?: string
  scenario: string
  path?: string
  window?: string
  steps: PlanStep[]
  checks: PlanCheck[]
  citations?: string[]
}

export interface HealChange {
  caseIndex: number
  stepIndex?: number
  field?: string
  op?: string
  from: string
  to: string
  source?: string
  method: 'deterministic' | 'llm'
  confidence?: number
}

export interface HealHistoryEntry {
  at: string
  revision: string
  changes: HealChange[]
}

export interface VerificationPlan {
  version: 1
  intent: string
  intentId?: string
  intentHash?: string
  executionContext?: ExecutionContext
  revision?: string
  snapshot?: string
  window?: string
  cases: PlanCase[]
  healHistory?: HealHistoryEntry[]
}

export interface PicidaeConfig {
  intentFile?: string
  plansDir?: string
  target?: 'web' | 'desktop'
  executionContext?: ExecutionContext
  web?: {
    backend?: 'ego' | 'playwright'
    localUrl?: string
    startCommand?: string
    readyUrl?: string
    readyTimeout?: number
    storageState?: string
    uploadRoot?: string
  }
  desktop?: {
    platform?: 'x11' | 'win32' | 'macos'
    overlay?: boolean
    routing?: 'tiered' | 'semantic' | 'vision'
    zoom?: boolean
    titlePattern?: string
    processName?: string
    cdpEndpoint?: string
  }
  privacy?: 'local-only' | 'allow-remote'
}

export interface Observation {
  intent: string
  before: string
  after: string
  path?: string
  requests?: string[]
  fields: Record<string, string>
}

export interface NativePoint {
  status: 'visible' | 'blocked'
  x: number
  y: number
}

export interface TraceEntry {
  op?: string
  target?: string
  key?: string
  route?: string
  tier?: number
  attempt?: number
  decision?: string
  track?: string
  reason?: string
  box?: number[]
  windowRect?: number[]
  frame?: Record<string, unknown>
  point?: NativePoint
  delivery?: 'confirmed_visual' | 'uncertain' | string
  pointerUnchanged?: boolean
  observed?: number
  revision?: number
  maxNoiseMad?: number
  roiMad?: number
  captureMs?: number
  modelMs?: number
  requestMs?: number
  gateMs?: number
  dispatchMs?: number
  settleMs?: number
}

export interface RequestRecord {
  method?: string
  path?: string
  url?: string
  status?: number
}

export const defaultWebBackend = 'ego' as const

export interface ReportRow {
  video?: string
  id?: string
  scenario?: string
  backend?: string
  status?: RowStatus
  passed?: boolean
  started?: boolean
  startup?: string[]
  requests?: Array<string | RequestRecord>
  actions?: Array<Record<string, unknown>>
  checks?: EvaluatedCheck[]
  verdicts?: EvaluatedCheck[]
  errors?: string[]
  consoleErrors?: string[]
  screenshots?: string[]
  trace?: TraceEntry[]
  vision?: TraceEntry[]
  elapsedMs?: number | null
  path?: string | null
  observation?: Observation | null
  errorCode?: string | null
  blocked?: string | null
  previous?: RowStatus
  monitor?: Record<string, unknown>
  summary?: {
    elapsedMs?: number
    vlmCalls?: number
    totalInputTokens?: number
    inputTokens?: number
  }
}

export interface VerificationReport {
  intent?: string
  intentId?: string | null
  intentHash?: string | null
  executionContext?: ExecutionContext | null
  executionContextHash?: string | null
  scenario?: string
  mocksHash?: string | null
  origin?: string
  target?: string
  platform?: string
  widths?: number[]
  height?: number
  model?: string | null
  webBackend?: 'ego' | 'playwright'
  headed?: boolean
  browser?: string
  privacyAudit?: Record<string, unknown> | null
  started?: string
  assets?: Record<string, string>
  results?: ReportRow[]
  verified?: boolean
  recovered?: string[]
  // Single-row legacy desktop report shape compatibility
  checks?: EvaluatedCheck[]
  verdicts?: EvaluatedCheck[]
  errors?: string[]
  trace?: TraceEntry[]
  vision?: TraceEntry[]
  summary?: ReportRow['summary']
}

const ajv = createAjv({ allErrors: true })

const executionContextSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    mode: { type: 'string', enum: ['dist', 'local', 'origin', 'desktop', 'cdp'] },
    networkPolicy: { type: 'string', enum: ['isolated', 'local-only', 'allow-origin'] },
    readOnly: { type: 'boolean' },
    allowUpload: { type: 'boolean' },
    allowedOrigin: { type: 'string' },
    constraints: { type: 'array', items: { type: 'string' } },
  },
} as const

export const planSchema = {
  type: 'object',
  required: ['version', 'intent', 'cases'],
  additionalProperties: true,
  properties: {
    version: { type: 'integer', const: 1 },
    intent: { type: 'string', minLength: 1 },
    intentId: { type: 'string' },
    intentHash: { type: 'string' },
    executionContext: executionContextSchema,
    revision: { type: 'string' },
    snapshot: { type: 'string' },
    window: { type: 'string' },
    cases: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        additionalProperties: true,
        properties: {
          scenario: { type: 'string' },
          path: { type: 'string' },
          window: { type: 'string' },
          steps: {
            type: 'array',
            items: {
              type: 'object',
              required: ['op'],
              additionalProperties: true,
              properties: {
                op: { type: 'string', enum: ['click', 'fill', 'press', 'select', 'scroll', 'wait', 'upload'] },
                target: { type: 'string' },
                value: { type: 'string' },
                direction: { type: 'string', enum: ['up', 'down', 'top', 'bottom'] },
                timeoutMs: { type: 'integer', minimum: 1 },
              },
            },
          },
          checks: {
            type: 'array',
            items: {
              type: 'object',
              required: ['kind'],
              additionalProperties: true,
              properties: {
                kind: {
                  type: 'string',
                  enum: [
                    'meaning',
                    'appears',
                    'disappears',
                    'absent',
                    'exact',
                    'path',
                    'value',
                    'checked',
                    'request',
                    'noRequest',
                  ],
                },
                target: { type: 'string' },
                expected: { type: 'string' },
                basis: { type: 'string' },
              },
            },
          },
          citations: { type: 'array', items: { type: 'string' } },
        },
      },
    },
  },
} as const

export const configSchema = {
  type: 'object',
  additionalProperties: true,
  properties: {
    intentFile: { type: 'string' },
    plansDir: { type: 'string' },
    target: { type: 'string', enum: ['web', 'desktop'] },
    privacy: { type: 'string', enum: ['local-only', 'allow-remote'] },
    executionContext: executionContextSchema,
    web: {
      type: 'object',
      additionalProperties: true,
      properties: {
        backend: { type: 'string', enum: ['ego', 'playwright'] },
        localUrl: { type: 'string' },
        startCommand: { type: 'string' },
        readyUrl: { type: 'string' },
        readyTimeout: { type: 'integer', minimum: 1 },
        storageState: { type: 'string' },
        uploadRoot: { type: 'string' },
      },
    },
    desktop: {
      type: 'object',
      additionalProperties: true,
      properties: {
        platform: { type: 'string', enum: ['x11', 'win32', 'macos'] },
        overlay: { type: 'boolean' },
        routing: { type: 'string', enum: ['tiered', 'semantic', 'vision'] },
        zoom: { type: 'boolean' },
        titlePattern: { type: 'string' },
        processName: { type: 'string' },
        cdpEndpoint: { type: 'string' },
      },
    },
  },
} as const

const validatePlanFn: ValidateFunction = ajv.compile(planSchema)
const validateConfigFn: ValidateFunction = ajv.compile(configSchema)

export function assertValidPlan(data: unknown): asserts data is VerificationPlan {
  if (!validatePlanFn(data)) {
    throw Error('Invalid or empty plan: ' + ajv.errorsText(validatePlanFn.errors))
  }
}

export function assertValidConfig(data: unknown): asserts data is PicidaeConfig {
  if (!validateConfigFn(data)) {
    throw Error('Invalid picidae config: ' + ajv.errorsText(validateConfigFn.errors))
  }
}
