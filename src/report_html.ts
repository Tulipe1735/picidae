import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { HealResult } from './heal.ts'
import type { ReportRow, TriageCategory, VerificationPlan, VerificationReport } from './schemas.ts'
import type { TriageSummary } from './triage.ts'
import { triageReport } from './triage.ts'

function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

const BADGE_CLASS: Record<TriageCategory, string> = {
  PASS: 'b-pass',
  APP_BUG: 'b-bug',
  PLAN_STALE: 'b-stale',
  INTENT_EVOLVED: 'b-evolved',
  ENV_BLOCKED: 'b-env',
  NEEDS_REVIEW: 'b-review',
}

function renderTiming(step: Record<string, any>): string {
  const parts: string[] = []
  if (step.captureMs !== undefined) parts.push(`cap ${step.captureMs}ms`)
  if (step.requestMs !== undefined) parts.push(`vlm ${step.requestMs}ms`)
  else if (step.modelMs !== undefined) parts.push(`vlm ${step.modelMs}ms`)
  if (step.gateMs !== undefined) parts.push(`gate ${step.gateMs}ms`)
  if (step.dispatchMs !== undefined) parts.push(`disp ${step.dispatchMs}ms`)
  if (step.settleMs !== undefined && step.settleMs > 0) parts.push(`settle ${step.settleMs}ms`)
  return parts.join(' · ')
}

function renderTimeline(row: ReportRow): string {
  const trace = row.trace || row.vision || []
  const actions = row.actions || []
  if (!trace.length && !actions.length) {
    return '<div class="empty">No recorded steps.</div>'
  }
  const items: Array<Record<string, any>> = trace.length ? trace : actions
  return `<div class="timeline">${items
    .map((step, idx) => {
      const tierLabel = step.tier ? `Tier ${step.tier}` : row.backend || 'Web'
      const trackLabel = step.track ? ` · ${step.track}` : ''
      const dec = step.decision || 'executed'
      const decCls =
        dec === 'dispatched' || dec === 'executed' ? 't-ok' : dec === 'stale' || dec === 'fallback' ? 't-warn' : 't-err'
      const timing = renderTiming(step)
      const extras: string[] = []
      if (step.point && Number.isInteger(step.point.x)) extras.push(`point (${step.point.x}, ${step.point.y})`)
      if (step.delivery) extras.push(`delivery: ${step.delivery}`)
      if (step.pointerUnchanged !== undefined) extras.push(`pointerUnchanged: ${step.pointerUnchanged}`)
      if (step.observed) extras.push(`observed: ${step.observed} frames`)
      if (step.maxNoiseMad !== undefined && step.maxNoiseMad > 0) extras.push(`noiseMAD: ${step.maxNoiseMad}`)
      if (step.reason) extras.push(`reason: ${step.reason}`)
      return `<div class="t-step">
      <div class="t-head">
        <span class="t-idx">#${idx + 1}</span>
        <strong>${esc(step.op || 'step')}</strong>
        <code>${esc(step.target || step.key || '')}</code>
        <span class="pill p-muted">${esc(tierLabel + trackLabel)}</span>
        <span class="pill ${decCls}">${esc(dec)}</span>
        ${timing ? `<span class="t-time">${esc(timing)}</span>` : ''}
      </div>
      ${extras.length ? `<div class="t-meta">${esc(extras.join(' | '))}</div>` : ''}
    </div>`
    })
    .join('')}</div>`
}

function renderChecks(row: ReportRow): string {
  const checks = row.checks || row.verdicts || []
  if (!checks.length) return '<div class="empty">No Oracle checks evaluated.</div>'
  return `<table class="tbl">
    <thead><tr><th>Status</th><th>Kind</th><th>Target</th><th>Expected</th><th>Actual</th></tr></thead>
    <tbody>${checks
      .map(c => {
        const cls = c.status === 'PASS' ? 'b-pass' : c.status === 'FAIL' ? 'b-bug' : 'b-review'
        const actual = typeof c.actual === 'string' ? c.actual : JSON.stringify(c.actual ?? '')
        return `<tr>
        <td><span class="badge ${cls}">${esc(c.status)}</span></td>
        <td><code>${esc(c.kind)}</code></td>
        <td><code>${esc(c.target || '—')}</code></td>
        <td><code>${esc(c.expected ?? '')}</code></td>
        <td><code>${esc(actual.slice(0, 180))}</code></td>
      </tr>`
      })
      .join('')}</tbody>
  </table>`
}

function renderScreenshots(row: ReportRow, reportDir: string | null, embedImages: boolean): string {
  const shots = row.screenshots || []
  if (!shots.length) return ''
  const cards = shots
    .map(file => {
      let src = file
      if (embedImages && reportDir) {
        const full = join(reportDir, file)
        if (existsSync(full)) {
          src = 'data:image/png;base64,' + readFileSync(full).toString('base64')
        }
      }
      return `<figure class="shot" onclick="openZoom(this.querySelector('img').src, '${esc(file)}')">
      <img src="${esc(src)}" alt="${esc(file)}" loading="lazy">
      <figcaption>${esc(file)}</figcaption>
    </figure>`
    })
    .join('')
  return `<div class="section-title">Screenshots</div><div class="shots">${cards}</div>`
}

function renderEvidence(row: ReportRow): string {
  const blocks: string[] = []
  const errors = [...(row.errors || []), ...(row.blocked ? [row.blocked] : [])]
  const uniqueErrors = [...new Set(errors)]
  if (uniqueErrors.length) {
    blocks.push(
      `<div class="section-title">Errors</div><pre class="code-box err-box">${esc(uniqueErrors.join('\n'))}</pre>`,
    )
  }
  if (row.consoleErrors?.length) {
    blocks.push(
      `<div class="section-title">Console Errors (${row.consoleErrors.length})</div><pre class="code-box err-box">${esc(row.consoleErrors.join('\n'))}</pre>`,
    )
  }
  if (row.requests?.length) {
    const reqLines = row.requests.map(r =>
      typeof r === 'string' ? r : `${r.method || 'GET'} ${r.path || r.url || ''}${r.status ? ' -> ' + r.status : ''}`,
    )
    blocks.push(
      `<div class="section-title">Captured Requests (${row.requests.length})</div><pre class="code-box">${esc(reqLines.join('\n'))}</pre>`,
    )
  }
  if (row.monitor) {
    blocks.push(
      `<div class="section-title">Desktop Non-Interference Monitor</div><pre class="code-box">${esc(JSON.stringify(row.monitor, null, 2))}</pre>`,
    )
  }
  return blocks.join('')
}

export function renderHtmlReport({
  report,
  triage = null,
  plan = null,
  healResult = null,
  reportDir = null,
  embedImages = false,
}: {
  report: VerificationReport
  triage?: TriageSummary | null
  plan?: VerificationPlan | null
  healResult?: HealResult | null
  reportDir?: string | null
  embedImages?: boolean
}): string {
  const computed = triage || triageReport(report, { plan })
  const rows: ReportRow[] = Array.isArray(report.results) ? report.results : [report as ReportRow]
  const vlmCalls = rows.reduce(
    (sum, r) =>
      sum +
      (r.summary?.vlmCalls ?? (r.trace || []).filter(t => t.requestMs !== undefined || t.modelMs !== undefined).length),
    0,
  )
  const totalTokens = rows.reduce((sum, r) => sum + (r.summary?.totalInputTokens ?? r.summary?.inputTokens ?? 0), 0)
  const elapsedMs = rows.reduce((sum, r) => sum + (r.elapsedMs ?? r.summary?.elapsedMs ?? 0), 0)

  const cardsHtml = computed.items
    .map((item, idx) => {
      const row = rows[idx] || {}
      const handoffJson = item.agentHandoff ? JSON.stringify(item.agentHandoff, null, 2) : ''
      return `<article class="card" data-cat="${esc(item.category)}">
      <header class="card-head">
        <div class="card-title-row">
          <span class="badge ${BADGE_CLASS[item.category] || 'b-env'}">${esc(item.category)}</span>
          <h3>${esc(item.id)} · ${esc(item.scenario)}</h3>
        </div>
        <div class="card-meta">
          ${row.path ? `<span>path: <code>${esc(row.path)}</code></span>` : ''}
          ${row.elapsedMs || row.summary?.elapsedMs ? `<span>${esc(row.elapsedMs ?? row.summary?.elapsedMs)} ms</span>` : ''}
        </div>
      </header>
      <div class="diagnosis">
        <div><strong>Root Cause:</strong> ${esc(item.headline)}</div>
        <div><strong>Next Action:</strong> ${esc(item.nextAction)}</div>
      </div>
      <div class="section-title">Execution Timeline</div>
      ${renderTimeline(row)}
      <div class="section-title">Frozen Oracle Checks</div>
      ${renderChecks(row)}
      ${renderScreenshots(row, reportDir, embedImages)}
      ${renderEvidence(row)}
      ${
        handoffJson
          ? `<div class="handoff">
        <div class="handoff-head">
          <strong>Coding Agent Repair Handoff</strong>
          <button type="button" class="copy-btn" data-copy="${esc(handoffJson)}" onclick="copyHandoff(this)">Copy JSON</button>
        </div>
        <pre class="code-box">${esc(handoffJson)}</pre>
      </div>`
          : ''
      }
    </article>`
    })
    .join('\n')

  const healBanner = healResult?.changes?.length
    ? `<section class="heal-banner">
    <strong>Auto-Heal Applied (${healResult.changes.length} step update(s) · Frozen Checks Verified Unchanged: <code>${esc(healResult.checksHash.slice(0, 12))}</code>)</strong>
    <ul>${healResult.changes.map(c => `<li><code>${esc(c.from)}</code> → <code>${esc(c.to)}</code> (${esc(c.method)}${c.source ? `, ${esc(c.source)}` : ''})</li>`).join('')}</ul>
  </section>`
    : ''

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Picidae Verification Report · ${esc(computed.overall)}</title>
<style>
  :root {
    --bg: #0f172a; --surface: #1e293b; --surface2: #0b1220; --text: #f1f5f9;
    --muted: #94a3b8; --border: #334155; --accent: #38bdf8;
    --pass: #22c55e; --bug: #ef4444; --stale: #f59e0b; --evolved: #a855f7; --env: #64748b; --review: #eab308;
  }
  @media (prefers-color-scheme: light) {
    :root {
      --bg: #f8fafc; --surface: #ffffff; --surface2: #f1f5f9; --text: #0f172a;
      --muted: #475569; --border: #e2e8f0; --accent: #0284c7;
    }
  }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 24px; background: var(--bg); color: var(--text); font: 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
  .wrap { max-width: 1120px; margin: 0 auto; display: flex; flex-direction: column; gap: 16px; }
  .top { background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 18px 20px; display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 14px; }
  .top h1 { margin: 0 0 4px; font-size: 18px; }
  .sub { color: var(--muted); font-size: 13px; }
  .stats { display: flex; flex-wrap: wrap; gap: 10px; }
  .stat { background: var(--surface2); border: 1px solid var(--border); border-radius: 8px; padding: 8px 12px; min-width: 92px; }
  .stat .k { font-size: 11px; color: var(--muted); text-transform: uppercase; }
  .stat .v { font-size: 16px; font-weight: 700; }
  .filters { display: flex; flex-wrap: wrap; gap: 8px; }
  .filter-btn { background: var(--surface); color: var(--text); border: 1px solid var(--border); border-radius: 999px; padding: 5px 12px; cursor: pointer; font-size: 12px; font-weight: 600; }
  .filter-btn.active { border-color: var(--accent); color: var(--accent); }
  .badge { display: inline-block; padding: 2px 9px; border-radius: 999px; font-size: 11px; font-weight: 700; letter-spacing: 0.02em; }
  .b-pass { background: color-mix(in srgb, var(--pass) 18%, transparent); color: var(--pass); }
  .b-bug { background: color-mix(in srgb, var(--bug) 18%, transparent); color: var(--bug); }
  .b-stale { background: color-mix(in srgb, var(--stale) 18%, transparent); color: var(--stale); }
  .b-evolved { background: color-mix(in srgb, var(--evolved) 18%, transparent); color: var(--evolved); }
  .b-env { background: color-mix(in srgb, var(--env) 22%, transparent); color: var(--muted); }
  .b-review { background: color-mix(in srgb, var(--review) 18%, transparent); color: var(--review); }
  .heal-banner { background: color-mix(in srgb, var(--stale) 12%, var(--surface)); border: 1px solid color-mix(in srgb, var(--stale) 45%, var(--border)); border-radius: 10px; padding: 12px 16px; }
  .heal-banner ul { margin: 6px 0 0 18px; padding: 0; }
  .card { background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 16px 18px; display: flex; flex-direction: column; gap: 12px; }
  .card-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 8px; }
  .card-title-row { display: flex; align-items: center; gap: 10px; }
  .card-title-row h3 { margin: 0; font-size: 15px; }
  .card-meta { display: flex; gap: 12px; color: var(--muted); font-size: 12px; }
  .diagnosis { background: var(--surface2); border-left: 3px solid var(--accent); padding: 10px 12px; border-radius: 6px; font-size: 13px; display: flex; flex-direction: column; gap: 4px; }
  .section-title { font-size: 12px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); margin-top: 4px; }
  .timeline { display: flex; flex-direction: column; gap: 6px; }
  .t-step { background: var(--surface2); border: 1px solid var(--border); border-radius: 8px; padding: 8px 10px; }
  .t-head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; font-size: 13px; }
  .t-idx { color: var(--muted); font-weight: 700; font-size: 12px; }
  .t-time { margin-left: auto; color: var(--muted); font-size: 12px; font-family: ui-monospace, monospace; }
  .t-meta { margin-top: 4px; font-size: 12px; color: var(--muted); font-family: ui-monospace, monospace; }
  .pill { padding: 1px 7px; border-radius: 999px; font-size: 11px; font-weight: 600; }
  .p-muted { background: var(--surface); border: 1px solid var(--border); color: var(--muted); }
  .t-ok { background: color-mix(in srgb, var(--pass) 16%, transparent); color: var(--pass); }
  .t-warn { background: color-mix(in srgb, var(--stale) 18%, transparent); color: var(--stale); }
  .t-err { background: color-mix(in srgb, var(--bug) 18%, transparent); color: var(--bug); }
  .tbl { width: 100%; border-collapse: collapse; font-size: 12.5px; }
  .tbl th, .tbl td { text-align: left; padding: 7px 9px; border-bottom: 1px solid var(--border); vertical-align: top; }
  .tbl th { color: var(--muted); font-weight: 600; }
  code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
  .code-box { margin: 0; background: var(--surface2); border: 1px solid var(--border); border-radius: 8px; padding: 10px 12px; overflow-x: auto; font-size: 12px; font-family: ui-monospace, monospace; }
  .err-box { border-color: color-mix(in srgb, var(--bug) 45%, var(--border)); color: #fca5a5; }
  .shots { display: grid; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); gap: 10px; }
  .shot { margin: 0; background: var(--surface2); border: 1px solid var(--border); border-radius: 8px; padding: 6px; cursor: zoom-in; }
  .shot img { width: 100%; height: 110px; object-fit: cover; border-radius: 4px; display: block; }
  .shot figcaption { margin-top: 4px; font-size: 11px; color: var(--muted); text-align: center; }
  .handoff { border: 1px dashed var(--accent); border-radius: 8px; padding: 10px 12px; }
  .handoff-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; }
  .copy-btn { background: var(--accent); color: #fff; border: 0; border-radius: 6px; padding: 4px 10px; font-size: 12px; font-weight: 600; cursor: pointer; }
  .empty { color: var(--muted); font-size: 12.5px; font-style: italic; }
  .zoom { position: fixed; inset: 0; background: rgba(0,0,0,0.82); display: none; align-items: center; justify-content: center; flex-direction: column; gap: 8px; z-index: 99; padding: 24px; }
  .zoom.open { display: flex; }
  .zoom img { max-width: 94vw; max-height: 84vh; border-radius: 8px; border: 1px solid var(--border); }
  .zoom span { color: #e2e8f0; font-size: 13px; }
</style>
</head>
<body>
<div class="wrap">
  <section class="top">
    <div>
      <h1><span class="badge ${BADGE_CLASS[computed.overall] || 'b-env'}">${esc(computed.overall)}</span> Picidae Troubleshooting Report</h1>
      <div class="sub">${esc(report.intent || plan?.intent || report.scenario || 'Verification Run')} · ${esc(report.started || new Date().toISOString())}</div>
    </div>
    <div class="stats">
      <div class="stat"><div class="k">Pass</div><div class="v">${computed.counts.PASS}/${computed.counts.total}</div></div>
      <div class="stat"><div class="k">App Bug</div><div class="v">${computed.counts.APP_BUG}</div></div>
      <div class="stat"><div class="k">Plan Stale</div><div class="v">${computed.counts.PLAN_STALE}</div></div>
      <div class="stat"><div class="k">Env Blocked</div><div class="v">${computed.counts.ENV_BLOCKED}</div></div>
      <div class="stat"><div class="k">VLM Calls</div><div class="v">${vlmCalls}</div></div>
      <div class="stat"><div class="k">Input Tokens</div><div class="v">${totalTokens}</div></div>
      <div class="stat"><div class="k">Elapsed</div><div class="v">${elapsedMs} ms</div></div>
    </div>
  </section>
  ${healBanner}
  <div class="filters">
    <button class="filter-btn active" onclick="filterCards('ALL', this)">All (${computed.counts.total})</button>
    <button class="filter-btn" onclick="filterCards('APP_BUG', this)">APP_BUG (${computed.counts.APP_BUG})</button>
    <button class="filter-btn" onclick="filterCards('PLAN_STALE', this)">PLAN_STALE (${computed.counts.PLAN_STALE})</button>
    <button class="filter-btn" onclick="filterCards('INTENT_EVOLVED', this)">INTENT_EVOLVED (${computed.counts.INTENT_EVOLVED})</button>
    <button class="filter-btn" onclick="filterCards('ENV_BLOCKED', this)">ENV_BLOCKED (${computed.counts.ENV_BLOCKED})</button>
    <button class="filter-btn" onclick="filterCards('PASS', this)">PASS (${computed.counts.PASS})</button>
  </div>
  ${cardsHtml}
</div>
<div class="zoom" id="zoom" onclick="this.classList.remove('open')">
  <img id="zoom-img" alt="">
  <span id="zoom-cap"></span>
</div>
<script>
  function filterCards(cat, btn) {
    document.querySelectorAll('.filter-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    document.querySelectorAll('.card').forEach(c => {
      c.style.display = (cat === 'ALL' || c.dataset.cat === cat) ? '' : 'none';
    });
  }
  function openZoom(src, cap) {
    document.getElementById('zoom-img').src = src;
    document.getElementById('zoom-cap').textContent = cap;
    document.getElementById('zoom').classList.add('open');
  }
  async function copyHandoff(btn) {
    try {
      await navigator.clipboard.writeText(btn.dataset.copy);
      btn.textContent = 'Copied';
      setTimeout(() => { btn.textContent = 'Copy JSON'; }, 1500);
    } catch {
      btn.textContent = 'Select & Copy';
    }
  }
</script>
</body>
</html>
`
}
