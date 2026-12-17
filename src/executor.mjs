import { execFileSync } from 'node:child_process'
import { realpath, stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { loadStorageState } from './env.mjs'
import { chromium } from 'playwright-core'

async function control(page, target, input) {
  if (typeof target !== 'string' || !target) throw Error('Invalid target')
  if (/^#[\w-]+$/.test(target)) return page.locator('[id="' + target.slice(1) + '"]')
  if (target.startsWith('#')) throw Error('Invalid target')
  let label = page.getByLabel(target, { exact: true })
  if (/^[\w-]+$/.test(target)) {
    label = label.or(page.locator('[id="' + target + '"]'))
    if (input) label = label.or(page.locator('[name="' + target + '"]'))
  }
  if (input) return label.or(page.getByPlaceholder(target, { exact: true }))
  const interactive = page.getByRole('button', { name: target, exact: true })
    .or(page.getByRole('link', { name: target, exact: true }))
    .or(page.getByRole('checkbox', { name: target, exact: true }))
    .or(page.getByRole('tab', { name: target, exact: true }))
    .or(page.getByRole('menuitem', { name: target, exact: true }))
  if (await interactive.count() === 1) return interactive
  if (await label.count() === 1) return label
  return page.getByText(target, { exact: true }).or(label)
}

async function fixturePath(root, file) {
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

async function select(locator, value) {
  if (typeof value !== 'string') throw Error('Invalid select option')
  const type = await locator.evaluate(el => el.tagName === 'SELECT' ? 'select' : el.getAttribute('role'))
  if (type === 'select') {
    const options = await locator.evaluate((el, value) => Array.from(el.options)
      .filter(o => o.label === value || o.value === value).map(o => ({ label: o.label, value: o.value })), value)
    if (options.length !== 1) throw Error('Missing or ambiguous select option')
    await locator.selectOption(options[0])
    return
  }
  if (type !== 'combobox' && type !== 'listbox') throw Error('Invalid select target')
  let list = locator
  if (type === 'combobox') {
    if (await locator.getAttribute('aria-expanded') !== 'true') await locator.click()
    const id = await locator.getAttribute('aria-controls') || await locator.getAttribute('aria-owns')
    if (id && !/^[\w:.-]+$/.test(id)) throw Error('Invalid listbox id')
    list = id ? locator.page().locator('[id="' + id + '"]') : locator.page().getByRole('listbox')
  }
  const escaped = await list.evaluate((_, name) => CSS.escape(name), value)
  const byValue = list.getByRole('option').and(list.locator('[value="' + escaped + '"]'))
  await list.getByRole('option', { name: value, exact: true }).or(byValue).click()
}

async function dispatch(page, step, uploadRoot) {
  const { op, target, value } = step
  const action = { op, target }
  if (op === 'wait') {
    const timeout = Math.min(step.timeoutMs ?? 4000, 10000)
    if (!Number.isInteger(timeout) || timeout < 1) throw Error('Invalid wait timeout')
    if (!target && !value) throw Error('Missing wait target or text')
    const locator = target ? await control(page, target, false) : page.getByText(value, { exact: true })
    await locator.waitFor({ state: 'visible', timeout })
    return action
  }
  if (op === 'scroll') {
    const locator = target ? await control(page, target, false) : page.locator('html')
    const direction = step.direction || value
    if (!direction && target) await locator.scrollIntoViewIfNeeded()
    else {
      if (!['up', 'down', 'top', 'bottom'].includes(direction)) throw Error('Invalid scroll direction')
      await locator.evaluate((el, direction) => {
        const top = { up: el.scrollTop - el.clientHeight, down: el.scrollTop + el.clientHeight,
          top: 0, bottom: el.scrollHeight }[direction]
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
      if (!await locator.evaluate(el => el.matches('input[type=file]'))) throw Error('Expected a file input')
      await locator.setInputFiles(file)
    }
    return action
  }
  if (op === 'press') {
    if (!/^(Tab|Shift\+Tab|Enter|Space|Escape|Arrow(Up|Down|Left|Right)|Backspace|Home|End|PageUp|PageDown|ControlOrMeta\+(Enter|a|z))$/.test(value)) {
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
    if (!await locator.evaluate(el => el === document.activeElement)) throw Error('Input did not get focus')
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.press('Backspace')
    await page.keyboard.insertText(value)
  }
  return { ...action, x, y }
}

export async function performStep(page, step, { uploadRoot } = {}) {
  try {
    return await dispatch(page, step, uploadRoot)
  } catch (error) {
    if (error.name === 'TimeoutError' || /strict mode violation|Invalid target|Missing or ambiguous/.test(error.message)) {
      error.code = 'PLAN_STALE'
      if (error.name === 'TimeoutError') {
        error.message = 'PLAN_STALE ' + step.op + ' target unavailable after deadline'
      }
    }
    throw error
  }
}

// Default DOM-grounded browser executor. Alternative executors (e.g. window-scoped
// anti-interference CU executors) implement this same session contract.
export async function createPlaywrightExecutor({ bypass, storageState, uploadRoot, signal } = {}) {
  const initialState = loadStorageState(storageState)
  signal?.throwIfAborted()
  const browser = await chromium.launch({
    headless: true,
    handleSIGINT: !signal, handleSIGTERM: !signal,
    chromiumSandbox: true,
    ...(process.platform === 'win32' && !process.env.CHROME
      ? { channel: 'chrome' }
      : { executablePath: process.env.CHROME || execFileSync('which', ['google-chrome'], { encoding: 'utf8' }).trim() }),
    proxy: bypass ? { server: 'http://127.0.0.1:1', bypass } : { server: 'http://127.0.0.1:1' },
  })
  const abort = () => browser.close().catch(() => {})
  if (signal?.aborted) {
    await browser.close()
    signal.throwIfAborted()
  }
  signal?.addEventListener('abort', abort, { once: true })
  return {
    version: browser.version(),
    async open({ width, site, row, storageState = initialState, uploadRoot: root = uploadRoot }) {
      const context = await browser.newContext({
        storageState: loadStorageState(storageState),
        viewport: { width, height: 900 },
        serviceWorkers: 'block',
        locale: 'zh-CN',
        reducedMotion: 'reduce',
      })
      let page
      try {
        page = await context.newPage()
        page.setDefaultTimeout(4000)
        row.consoleErrors ??= []
        page.on('pageerror', e => row.errors.push(e.message))
        page.on('console', msg => {
          if (msg.type() === 'error') row.consoleErrors.push(msg.text())
        })
        page.on('response', response => {
          const status = response.status()
          if (status >= 400) {
            row.requests.push({ method: response.request().method(), path: new URL(response.url()).pathname, status })
          }
        })
        await site.attach(context, row)
      } catch (error) {
        await context.close()
        throw error
      }
      return {
        goto: url => page.goto(url, { timeout: 75000, waitUntil: 'networkidle' }),
        text: () => page.locator('body').innerText(),
        perform: step => performStep(page, step, { uploadRoot: root }),
        settle: async () => {
          await page.waitForTimeout(500)
          await page.waitForLoadState('networkidle')
        },
        readFields: async checks => {
          const fields = Object.create(null)
          for (const { kind, target } of checks) {
            if (!['value', 'checked'].includes(kind)) continue
            const element = await control(page, target, true)
            if (await element.isVisible()) {
              fields[target] = kind === 'value' ? await element.inputValue() : String(await element.isChecked())
            }
          }
          return fields
        },
        path: () => new URL(page.url()).pathname,
        screenshot: filePath => page.screenshot({ path: filePath, animations: 'disabled', caret: 'hide' }),
        close: () => context.close(),
      }
    },
    close() {
      signal?.removeEventListener('abort', abort)
      return browser.close()
    },
  }
}
