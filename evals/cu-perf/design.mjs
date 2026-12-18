import { readFileSync } from 'node:fs'
export const scenarios = [
  'cold-start-read',
  'tier1-semantic',
  'tier2-noise-gate',
  'tier2-canvas-restore',
  'takeover-preempt',
]
export const key = ({ scenario, backend, runIndex }) => [scenario, backend, runIndex].join('/')
export const readTrials = path =>
  readFileSync(path, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line))
