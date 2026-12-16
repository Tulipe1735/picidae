import { execFileSync } from 'node:child_process'
import { chromium } from 'playwright-core'

async function control(page, target, input) {
  if (/^#[\w-]+$/.test(target)) return page.locator('[id="' + target.slice(1) + '"]')
  if (!target || target.startsWith('#')) throw Error('Invalid target')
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
  return page.getByText(target, { exact: true }).or(label)
}

async function performStep(page, step) {
  if (step.op === 'press') {
    if (!/^(Tab|Shift\+Tab|Enter|Space|Escape|Arrow(Up|Down|Left|Right)|Backspace)$/.test(step.value)) {
      throw Error('Unsupported key')
    }
    await page.keyboard.press(step.value)
    return { key: step.value }
  }
  if (!['click', 'fill'].includes(step.op)) throw Error('Unsupported action')
  const locator = await control(page, step.target, step.op === 'fill')
  await locator.scrollIntoViewIfNeeded()
  await locator.click({ trial: true })
  const box = await locator.boundingBox()
  if (!box) throw Error('Invisible target')
  const x = Math.round(box.x + box.width / 2)
  const y = Math.round(box.y + box.height / 2)
  await page.mouse.click(x, y)
  if (step.op === 'fill') {
    if (!await locator.evaluate(el => el === document.activeElement)) throw Error('Input did not get focus')
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.press('Backspace')
    await page.keyboard.insertText(step.value)
  }
  return { op: step.op, target: step.target, x, y }
}

// Default DOM-grounded browser executor. Alternative executors (e.g. window-scoped
// anti-interference CU executors) implement this same session contract.
export async function createPlaywrightExecutor({ bypass } = {}) {
  const browser = await chromium.launch({
    headless: true,
    chromiumSandbox: true,
    executablePath: process.env.CHROME || execFileSync('which', ['google-chrome'], { encoding: 'utf8' }).trim(),
    proxy: bypass ? { server: 'http://127.0.0.1:1', bypass } : { server: 'http://127.0.0.1:1' },
  })
  return {
    version: browser.version(),
    async open({ width, site, row }) {
      const context = await browser.newContext({
        viewport: { width, height: 900 },
        serviceWorkers: 'block',
        locale: 'zh-CN',
        reducedMotion: 'reduce',
      })
      const page = await context.newPage()
      page.setDefaultTimeout(4000)
      page.on('pageerror', e => row.errors.push(e.message))
      await site.attach(context, row)
      return {
        goto: url => page.goto(url, { timeout: 75000, waitUntil: 'networkidle' }),
        text: () => page.locator('body').innerText(),
        perform: step => performStep(page, step),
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
    close: () => browser.close(),
  }
}
