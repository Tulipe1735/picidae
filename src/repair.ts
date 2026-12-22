import { healBindings } from './heal.ts'
import type { IntentEntry } from './intents.ts'
import { intentHash } from './intents.ts'
import type { ModelCall } from './model.ts'
import { assemble, splitPlan } from './plans.ts'
import type { VerificationPlan } from './schemas.ts'
import { repository } from './source.ts'

export async function healPlan({
  plan,
  repoDir,
  intentEntry,
  call,
}: {
  plan: VerificationPlan
  repoDir: string
  intentEntry?: IntentEntry | null
  call?: ModelCall | null
}) {
  if (intentEntry && (plan.intentHash || intentHash(plan.intent)) !== intentEntry.hash) {
    throw Error(`Intent [${intentEntry.id}] evolved; regenerate via peck sync instead of auto-healing`)
  }
  const { spec, bindings } = splitPlan(plan)
  const result = await healBindings({ bindings, repo: repository(repoDir), call })
  return { ...result, plan: assemble(spec, result.bindings) }
}
