import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { realpath, rename, stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import type { Locator, Page } from 'playwright-core'
import { chromium } from 'playwright-core'
import type { StorageStateObject } from './env.ts'
import { loadStorageState } from './env.ts'
import type { PlanCheck, PlanStep, ReportRow } from './schemas.ts'
import type { SiteController } from './site.ts'

export function findChromeExecutable(): string | undefined {
  if (process.env.CHROME) return process.env.CHROME
  if (process.platform === 'win32') return undefined
  if (process.platform === 'darwin') {
    const macPaths = [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    ]
    for (const candidate of macPaths) {
      if (existsSync(candidate)) return candidate
    }
  }
  for (const bin of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']) {
    try {
      const found = execFileSync('which', [bin], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
      if (found) return found
    } catch {
      // try next candidate
    }
  }
  return undefined
}

async function control(page: Page, target: string | undefined, input: boolean): Promise<Locator> {
  if (typeof target !== 'string' || !target) throw Error('Invalid target')
  const tagOrdinal = target.match(/^(textarea|input|contenteditable)(?::(\d+))?$/i)
  if (tagOrdinal) {
    const kind = tagOrdinal[1].toLowerCase()
    const index = tagOrdinal[2] ? Number(tagOrdinal[2]) : null
    if (index !== null && (!Number.isInteger(index) || index < 1)) throw Error('Invalid target')
    const sel =
      kind === 'textarea'
        ? 'textarea'
        : kind === 'contenteditable'
          ? '[contenteditable]'
          : 'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"])'
    const base = page.locator(sel)
    return index !== null ? base.nth(index - 1) : base
  }
  if (/^#[\w-]+$/.test(target)) return page.locator('[id="' + target.slice(1) + '"]')
  if (target.startsWith('#')) throw Error('Invalid target')
  let label = page.getByLabel(target, { exact: true })
  if (/^[\w-]+$/.test(target)) {
    label = label.or(page.locator('[id="' + target + '"]'))
    if (input) label = label.or(page.locator('[name="' + target + '"]'))
  }
  if (input) return label.or(page.getByPlaceholder(target, { exact: true }))
  const interactive = page
    .getByRole('button', { name: target, exact: true })
    .or(page.getByRole('link', { name: target, exact: true }))
    .or(page.getByRole('checkbox', { name: target, exact: true }))
    .or(page.getByRole('tab', { name: target, exact: true }))
    .or(page.getByRole('menuitem', { name: target, exact: true }))
  if ((await interactive.count()) === 1) return interactive
  if ((await label.count()) === 1) return label
  return page.getByText(target, { exact: true }).or(label)
}

export async function fixturePath(root: string | undefined, file: string | undefined): Promise<string> {
  if (!root || typeof file !== 'string' || !file || isAbsolute(file) || file.split(/[\\/]/).includes('..')) {
    throw Error('Upload requires a relative fixture path inside uploadRoot')
  }
  const base = await realpath(root)
  const path = await realpath(resolve(base, file))
  const name = relative(base, path)
  if (isAbsolute(name) || name === '..' || name.startsWith('..' + sep) || !(await stat(path)).isFile()) {
    throw Error('Upload outside uploadRoot or not a file')
  }
  return path
}

async function select(locator: Locator, value: string | undefined): Promise<void> {
  if (typeof value !== 'string') throw Error('Invalid select option')
  const type = await locator.evaluate(el => (el.tagName === 'SELECT' ? 'select' : el.getAttribute('role')))
  if (type === 'select') {
    const options = await locator.evaluate(
      (el, val) =>
        Array.from((el as HTMLSelectElement).options)
          .filter(o => o.label === val || o.value === val)
          .map(o => ({ label: o.label, value: o.value })),
      value,
    )
    if (options.length !== 1) throw Error('Missing or ambiguous select option')
    await locator.selectOption(options[0])
    return
  }
  if (type !== 'combobox' && type !== 'listbox') throw Error('Invalid select target')
  let list = locator
  if (type === 'combobox') {
    if ((await locator.getAttribute('aria-expanded')) !== 'true') await locator.click()
    const id = (await locator.getAttribute('aria-controls')) || (await locator.getAttribute('aria-owns'))
    if (id && !/^[\w:.-]+$/.test(id)) throw Error('Invalid listbox id')
    list = id ? locator.page().locator('[id="' + id + '"]') : locator.page().getByRole('listbox')
  }
  const escaped = await list.evaluate((_, name) => CSS.escape(name), value)
  const byValue = list.getByRole('option').and(list.locator('[value="' + escaped + '"]'))
  await list.getByRole('option', { name: value, exact: true }).or(byValue).click()
}

async function dispatch(page: Page, step: PlanStep, uploadRoot?: string): Promise<Record<string, unknown>> {
  const { op, target, value } = step
  const action: Record<string, unknown> = { op, target }
  if (op === 'wait') {
    const timeout = Math.min(step.timeoutMs ?? 4000, 10000)
    if (!Number.isInteger(timeout) || timeout < 1) throw Error('Invalid wait timeout')
    if (!target && !value) throw Error('Missing wait target or text')
    const locator = target ? await control(page, target, false) : page.getByText(value!, { exact: true })
    await locator.waitFor({ state: 'visible', timeout })
    return action
  }
  if (op === 'scroll') {
    const locator = target ? await control(page, target, false) : page.locator('html')
    const direction = step.direction || value
    if (!direction && target) await locator.scrollIntoViewIfNeeded()
    else {
      if (!direction || !['up', 'down', 'top', 'bottom'].includes(direction)) throw Error('Invalid scroll direction')
      await locator.evaluate((el, dir) => {
        const top = {
          up: el.scrollTop - el.clientHeight,
          down: el.scrollTop + el.clientHeight,
          top: 0,
          bottom: el.scrollHeight,
        }[dir as 'up' | 'down' | 'top' | 'bottom']
        el.scrollTo({ top, behavior: 'instant' })
      }, direction)
    }
    return { ...action, direction }
  }
  if (op === 'select' || op === 'upload') {
    const locator = await control(page, target, true)
    if (op === 'select') await select(locator, value)
    else {
      const file = await fixturePath(uploadRoot, value)
      if (!(await locator.evaluate(el => el.matches('input[type=file]')))) throw Error('Expected a file input')
      await locator.setInputFiles(file)
    }
    return action
  }
  if (op === 'press') {
    if (
      !value ||
      !/^(Tab|Shift\+Tab|Enter|Space|Escape|Arrow(Up|Down|Left|Right)|Backspace|Home|End|PageUp|PageDown|ControlOrMeta\+(Enter|a|z))$/.test(
        value,
      )
    ) {
      throw Error('Unsupported key')
    }
    await page.keyboard.press(value)
    return { key: value }
  }
  if (!['click', 'fill'].includes(op)) throw Error('Unsupported action')
  if (op === 'fill' && typeof value !== 'string') throw Error('Missing field value')
  const locator = await control(page, target, op === 'fill')
  await locator.scrollIntoViewIfNeeded()
  await locator.click({ trial: true })
  const box = await locator.boundingBox()
  if (!box) throw Error('Invisible target')
  const x = Math.round(box.x + box.width / 2)
  const y = Math.round(box.y + box.height / 2)
  await page.mouse.click(x, y)
  if (op === 'fill') {
    if (!(await locator.evaluate(el => el === document.activeElement || el.contains(document.activeElement)))) {
      throw Error('Input did not get focus')
    }
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.press('Backspace')
    await page.keyboard.insertText(value!)
  }
  return { ...action, x, y }
}

export async function performStep(
  page: Page,
  step: PlanStep,
  { uploadRoot }: { uploadRoot?: string } = {},
): Promise<Record<string, unknown>> {
  try {
    return await dispatch(page, step, uploadRoot)
  } catch (error) {
    const err = error as Error & { code?: string }
    if (err.name === 'TimeoutError' || /strict mode violation|Invalid target|Missing or ambiguous/.test(err.message)) {
      err.code = 'PLAN_STALE'
      if (err.name === 'TimeoutError') {
        err.message = 'PLAN_STALE ' + step.op + ' target unavailable after deadline'
      }
    }
    throw err
  }
}

export interface PlaywrightExecutorOptions {
  headed?: boolean
  bypass?: string | null
  storageState?: string | StorageStateObject
  uploadRoot?: string
  signal?: AbortSignal
  videoDir?: string
  settleMs?: number
  networkIdleTimeoutMs?: number
}

export interface BrowserSession {
  reload?: () => Promise<void>
  goto: (url: string) => Promise<unknown>
  text: () => Promise<string>
  perform: (step: PlanStep) => Promise<Record<string, unknown>>
  settle: () => Promise<void>
  readFields: (checks: PlanCheck[]) => Promise<Record<string, string>>
  path: () => string
  screenshot: (filePath: string) => Promise<Buffer>
  close: () => Promise<void>
}

export interface PlaywrightExecutor extends WebExecutor {
  open: (opts: Parameters<WebExecutor['open']>[0]) => Promise<BrowserSession & { page: Page }>
}

export interface WebExecutor {
  version: string
  open: (opts: {
    width: number
    site: SiteController
    row: ReportRow & { requests: unknown[]; startup: unknown[]; errors: string[]; consoleErrors?: string[] }
    storageState?: string | StorageStateObject
    uploadRoot?: string
  }) => Promise<BrowserSession>
  close: () => Promise<void>
}

// Playwright baseline. Alternative executors (e.g. window-scoped
// anti-interference CU executors) implement this same session contract.
export async function createPlaywrightExecutor({
  headed = false,
  bypass,
  storageState,
  uploadRoot,
  signal,
  videoDir,
  settleMs = 500,
  networkIdleTimeoutMs = 4000,
}: PlaywrightExecutorOptions = {}): Promise<PlaywrightExecutor> {
  const initialState = loadStorageState(storageState)
  signal?.throwIfAborted()
  const executablePath = findChromeExecutable()
  if (process.platform !== 'win32' && !executablePath) {
    throw Error('Chrome/Chromium executable not found. Install google-chrome or set CHROME=/path/to/chrome')
  }
  const browser = await chromium.launch({
    headless: !headed,
    handleSIGINT: !signal,
    handleSIGTERM: !signal,
    chromiumSandbox: true,
    ...(executablePath ? { executablePath } : { channel: 'chrome' }),
    proxy: bypass ? { server: 'http://127.0.0.1:1', bypass } : { server: 'http://127.0.0.1:1' },
  })
  const abort = () => {
    browser.close().catch(() => {})
  }
  if (signal?.aborted) {
    await browser.close()
    signal.throwIfAborted()
  }
  signal?.addEventListener('abort', abort, { once: true })
  return {
    version: browser.version(),
    async open({ width, site, row, storageState: nextState = initialState, uploadRoot: root = uploadRoot }) {
      const context = await browser.newContext({
        baseURL: site.host,
        storageState: loadStorageState(nextState) as any,
        viewport: { width, height: 900 },
        recordVideo: videoDir
          ? {
              dir: videoDir,
              size: { width, height: 900 },
              showActions: {
                duration: 750,
                style: { title: 'display: none', highlight: 'outline: 2px solid #0891b2; border-radius: 4px' },
              },
            }
          : undefined,
        serviceWorkers: 'block',
        locale: 'zh-CN',
        reducedMotion: 'reduce',
      })
      let page: Page
      const dialogs: string[] = []
      try {
        page = await context.newPage()
        page.setDefaultTimeout(4000)
        row.consoleErrors ??= []
        page.on('dialog', d => {
          dialogs.push(d.message())
          d.dismiss().catch(() => {})
        })
        page.on('pageerror', e => row.errors.push(e.message))
        page.on('console', msg => {
          if (msg.type() === 'error') row.consoleErrors!.push(msg.text())
        })
        page.on('response', response => {
          const status = response.status()
          if (status >= 400) {
            row.requests.push({
              method: response.request().method(),
              path: new URL(response.url()).pathname,
              status,
            })
          }
        })
        await site.attach(context, row)
      } catch (error) {
        await context.close()
        throw error
      }
      return {
        page,
        goto: async url => {
          try {
            return await page.goto(url, { timeout: 75000, waitUntil: 'networkidle' })
          } catch (error) {
            // Fall back to load state if an app keeps persistent SSE/polling connections open.
            if ((error as Error)?.name === 'TimeoutError' && page.url() !== 'about:blank') {
              await page.waitForLoadState('domcontentloaded')
              return null
            }
            throw error
          }
        },
        text: async () => {
          const body = await page.locator('body').innerText()
          return dialogs.length ? [body, ...dialogs].filter(Boolean).join('\n') : body
        },
        perform: step => performStep(page, step, { uploadRoot: root }),
        settle: async () => {
          if (settleMs > 0) await page.waitForTimeout(settleMs)
          await page.waitForLoadState('networkidle', { timeout: networkIdleTimeoutMs }).catch(() => {})
        },
        readFields: async checks => {
          const fields: Record<string, string> = Object.create(null)
          for (const { kind, target } of checks) {
            if (!['value', 'checked'].includes(kind)) continue
            const element = await control(page, target, true)
            if (await element.isVisible()) {
              fields[target] =
                kind === 'value'
                  ? await element.evaluate(el =>
                      el.matches('input,textarea,select')
                        ? (el as HTMLInputElement).value
                        : (el.textContent ?? '').trim(),
                    )
                  : String(await element.isChecked())
            }
          }
          return fields
        },
        path: () => new URL(page.url()).pathname,
        screenshot: filePath => page.screenshot({ path: filePath, animations: 'disabled', caret: 'hide' }),
        close: async () => {
          const video = videoDir && page.video()
          await context.close()
          if (videoDir && video && row.id) {
            const file = row.id + '.webm'
            await rename(await video.path(), resolve(videoDir, file))
            row.video = file
          }
        },
      }
    },
    close() {
      signal?.removeEventListener('abort', abort)
      return browser.close()
    },
  }
}
