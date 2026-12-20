import { setTimeout as delay } from 'node:timers/promises'

const sample = 'abcdefgh12345678ijklmnop23456789qrstuvwx34567890'

// 接管前的前缀和固定负载使用同一序列。计数不依赖已收到的字符。
export function matchesGeneratedPrefix(expected, issued) {
  return (
    typeof expected === 'string' &&
    Number.isSafeInteger(issued) &&
    issued > 0 &&
    expected.length === issued &&
    expected === sample.repeat(Math.ceil(issued / sample.length)).slice(0, issued)
  )
}

export function manualProgress(row) {
  if (
    !row.started ||
    !row.typingReadyAt ||
    !row.active ||
    !row.firstResponder ||
    row.keyWindow !== 'Picidae Typist' ||
    row.front !== 'typist'
  )
    throw Error('Manual input lost focus or not ready')
  if (row.transferAttempts !== 0 || row.generatedKeyDowns !== 0)
    throw Error('Unexpected transfer or generated input during manual trial')
  // 组字时 string 可能已有待选文字，只看正式的编辑通知。
  return row.composing ? 0 : (row.changes.at(-1)?.length ?? 0)
}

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
      session?.signal?.throwIfAborted()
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
        return manualProgress(await typist.status())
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
