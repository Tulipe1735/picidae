import { ask } from '../src/model.ts'
import { evaluate } from '../src/oracle.ts'
import { b1Schema, compileB1Body, createPlaywrightExpect, locatorGuidance } from './baseline-b1-playwright.mjs'

const prompt = `Write only the browser actions for the supplied trigger as a JavaScript Playwright function body.
Available variables are page, baseURL and checkpoint. Navigate to the entry route using page.goto.
After setup and immediately before the trigger actions, call await checkpoint() exactly once.
It takes no arguments and records browser evidence. End immediately after the trigger.
Do not write assertions, mock requests, or substitute an API or page.evaluate for UI actions.
Use no imports or test wrapper. Return testBody and blocked (empty if executable).
${locatorGuidance}`

export async function generateSemanticActions({ call, scenario, source, instruction }) {
  const answer = await ask(call, prompt + '\n' + instruction, { scenario, source }, b1Schema, result => {
    if (!result.blocked) compileB1Body(result.testBody)
  })
  if (answer.blocked) throw Error('Blocked: ' + answer.blocked)
  return compileB1Body(answer.testBody).code
}

export async function runSemanticPlaywright({ executor, site, plan, judge, width = 1440 }) {
  const row = { started: false, startup: [], requests: [], errors: [], checks: [] }
  const session = await executor.open({ width, site, row })
  let observation
  try {
    let before
    let checkpointCalled = false
    const checkpoint = async () => {
      if (checkpointCalled) throw Error('Duplicate checkpoint')
      checkpointCalled = true
      if (new URL(session.page.url()).origin !== site.host) throw Error('Checkpoint outside the application')
      await session.settle()
      before = await session.text()
      row.started = true
    }
    const { fn } = compileB1Body(plan.testBody)
    await fn(session.page, createPlaywrightExpect(site.host), site.host, checkpoint)
    if (before === undefined) throw Error('Missing checkpoint')
    await session.settle()
    observation = {
      intent: plan.intent, before, after: await session.text(), path: session.path(),
      requests: row.requests, fields: await session.readFields(plan.checks),
    }
  } catch (error) {
    row.errors.push(error.message)
  } finally {
    await session.close()
  }
  if (observation && !row.errors.length) {
    try {
      for (const check of plan.checks) row.checks.push(await evaluate(check, observation, judge))
    } catch (error) {
      row.errors.push(error.message)
    }
  }
  const status = row.errors.length ? 'BLOCKED'
    : row.checks.some(check => check.status === 'FAIL') ? 'FAIL'
    : row.checks.some(check => check.status === 'REVIEW') ? 'REVIEW' : 'PASS'
  return { ...row, status }
}
