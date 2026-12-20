import { vision } from './cu-benchmark/vision.mjs'

export async function runHistoryCU({ executor, site, entry, intent, provider, width = 1440 }) {
  const row = { started: false, startup: [], requests: [], errors: [], calls: [], actions: [] }
  const session = await executor.open({ width, site, row })
  const { page } = session
  try {
    const url = new URL(entry, site.host)
    if (url.origin !== site.host) throw Error('Invalid entry origin')
    await session.goto(url.href)
    row.started = true
    for (let step = 0; step < 6; step++) {
      await session.settle()
      const answer = await vision(provider, 'agent', { intent, history: row.actions },
        await session.screenshot(), row.calls)
      if (answer.action === 'PASS' || answer.action === 'FAIL') {
        return { ...row, status: row.errors.length ? 'BLOCKED' : answer.action, reason: answer.reason }
      }
      const viewport = page.viewportSize()
      await page.mouse.click(Math.round(answer.x * (viewport.width - 1) / 999),
        Math.round(answer.y * (viewport.height - 1) / 999))
      if (answer.action === 'fill') {
        await page.keyboard.press('ControlOrMeta+a')
        await page.keyboard.insertText(answer.value)
      }
      row.actions.push(answer)
    }
    return { ...row, status: 'REVIEW', reason: 'Action budget exhausted' }
  } catch (error) {
    return { ...row, status: 'BLOCKED', errors: [...row.errors, error.message] }
  } finally {
    await session.close()
  }
}
