import { mkdirSync, writeFileSync } from 'node:fs'
import { guestSession } from '../../src/desktop-replay.ts'
import { observeSession, probeSession } from '../../src/verifier.ts'

const session = guestSession(Number(process.argv[2]))
mkdirSync('snapshot')
await probeSession(session, 'inspect')
const { text } = await observeSession(session, 'snapshot', 0)
writeFileSync('snapshot/evidence.json', text)
