import { setTimeout as delay } from 'node:timers/promises'

export async function typeDuringActions({
  human,
  stress,
  sustained,
  control = false,
  burst = false,
  accelerate,
  typist,
  session,
  expected,
  steps,
  observeFill,
  check,
  waitFor,
  cancel,
}) {
  // 键入与执行使用独立任务，AXPress 阻塞时打字仍在继续。
  let count = 0
  let typingError
  let stopTyping = false
  const input = (async () => {
    if (human) return
    for (let i = 0; i < expected.length && !stopTyping; ) {
      // 独立负载组只改变 Typist 频率，不暂停模型、提交或 AXPress。
      const fast = stress || (burst && accelerate())
      const batch = fast ? 8 : 1
      const row = await typist.request(stress || sustained || burst ? 'typeBurst' : 'type', {
        text: expected.slice(i, i + batch),
      })
      const length = stress || sustained || burst ? row.length : (row.changes.at(-1)?.length ?? 0)
      check(
        !row.composing && length === Math.min(i + batch, expected.length),
        'Unexpected input during generated workload',
      )
      count = length
      i += batch
      if (!fast) await delay(27)
    }
  })().catch(error => {
    typingError = error
    cancel(error)
  })
  async function until(length) {
    await waitFor(
      async () => {
        if (typingError) throw typingError
        if (!human) return count
        const row = await typist.status()
        if (row.changes.length) check(row.active && row.firstResponder, 'Manual input lost focus')
        // 只使用已落盘到观察时间线的编辑事件，不能用输入法组合中的字符串提前触发。
        return row.composing ? 0 : (row.changes.at(-1)?.length ?? 0)
      },
      n => n >= length,
      'Typing timed out',
      human ? 120000 : sustained || burst ? 60000 : 8000,
      stress ? 1 : 25,
    )
  }
  try {
    if (control) return await until(expected.length)
    await until(4)
    await session.perform(steps[0])
    await observeFill()
    await until(burst ? 240 : Math.floor(expected.length / 2))
    await session.perform(steps[1])
    await until(expected.length)
  } catch (error) {
    throw typingError ?? error
  } finally {
    stopTyping = true
    await input
  }
}
