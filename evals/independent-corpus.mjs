import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { sha } from '../src/source.ts'

export const strata = Object.freeze({
  ecommerce: 10,
  cms: 8,
  authentication: 8,
  projectManagement: 8,
  productivity: 8,
  fullStack: 8,
})

const sourceKinds = new Set(['issue', 'bug-report', 'user-feedback', 'requirements', 'acceptance-criteria', 'pr-discussion'])
const timestamp = value => typeof value === 'string' && Number.isFinite(Date.parse(value))
const revision = value => typeof value === 'string' && /^[0-9a-f]{40}$/.test(value)
const present = value => typeof value === 'string' && value.trim().length > 0

export function validateIndependentCorpus(cases, evidenceDir) {
  function verifyArtifact(artifact) {
    if (!artifact || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(artifact.file) ||
        sha(readFileSync(resolve(evidenceDir, artifact.file))) !== artifact.sha256) {
      throw Error('Missing or changed evidence artifact')
    }
  }

  for (const item of cases) {
    const { provenance: p } = item
    if (!Object.hasOwn(strata, item.stratum) || item.repo.toLowerCase() === 'calculator' ||
        !present(item.intent) || !revision(item.parent) || !revision(item.fixed) || item.parent === item.fixed) {
      throw Error('Invalid independent case ' + item.id)
    }
    if (!p || !sourceKinds.has(p.source?.kind) || !/^https:\/\//.test(p.source?.url ?? '') ||
        !timestamp(p.source.publishedAt) || !timestamp(p.intentFrozenAt) ||
        new URL(p.source.url).pathname.split('/').includes('commit') ||
        !present(p.intentAuthor) || !present(p.pairCurator) || !present(p.witness?.reviewer) ||
        new Set([p.intentAuthor, p.pairCurator, p.witness.reviewer]).size !== 3 ||
        p.fixBlind !== true || p.intentSha256 !== sha(item.intent) ||
        Date.parse(p.source.publishedAt) > Date.parse(p.intentFrozenAt) ||
        !timestamp(p.witness.observedAt) || Date.parse(p.witness.observedAt) < Date.parse(p.intentFrozenAt) ||
        p.witness.buggy?.revision !== item.parent || p.witness.buggy?.verdict !== 'FAIL' ||
        p.witness.fixed?.revision !== item.fixed || p.witness.fixed?.verdict !== 'PASS') {
      throw Error('Incomplete independent provenance for ' + item.id)
    }
    verifyArtifact(p.source.snapshot)
    verifyArtifact(p.witness.buggy)
    verifyArtifact(p.witness.fixed)
    if (p.witness.buggy.file === p.witness.fixed.file || p.witness.buggy.sha256 === p.witness.fixed.sha256) {
      throw Error('Expected distinct pair evidence for ' + item.id)
    }
  }
}
