// 固定同一份 worker、两个夹具和测试源码。每轮校验，禁止将不同构建混作一批。
import { createHash } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { batches, terraOptions } from './matrix.mjs'
import { parseOptions } from './options.mjs'
import { pauseForCapture } from './interference.mjs'

const repo = fileURLToPath(new URL('../../..', import.meta.url))
const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex')
const read = path => JSON.parse(readFileSync(path, 'utf8'))
const save = (file, value) => writeFileSync(file, JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
const frameworks = ['swiftui', 'electron']
const live = (id, args) => [id, args + ' ' + terraOptions]
export const releasePlan = [
  ['start-cancel', '--scenario m3 --fault stream-start'],
  ...batches.series,
  ...['appkit', ...frameworks].map(f => live(f + '-terra', '--framework ' + f + ' --scenario m3 --routing vision')),
  ...frameworks.flatMap(f => [
    ...['early', 'mid', 'commit'].map(phase =>
      live(f + '-take-' + phase, '--framework ' + f + ' --scenario m4 --phase ' + phase + ' --trigger focusB'),
    ),
    live(f + '-typing-takeover', '--framework ' + f + ' --scenario m4 --typing takeover --phase mid --trigger focusB'),
    ...['sustained', 'burst'].map(mode =>
      live(f + '-' + mode, '--framework ' + f + ' --scenario m5 --routing vision --typing ' + mode),
    ),
  ]),
  ...['human', 'ime'].flatMap(mode =>
    frameworks.map(f => live(f + '-' + mode, '--framework ' + f + ' --scenario m5 --routing vision --typing ' + mode)),
  ),
].map(([id, args]) => {
  const opts = parseOptions(args.split(' '))
  return { id, args, manual: opts.human, fixture: opts.discovery ? 'Catalog' : 'Fixture' }
})

function inputHashes() {
  const paths = execFileSync(
    'git',
    [
      'ls-files',
      '--cached',
      '--others',
      '--exclude-standard',
      '--',
      'src',
      'evals/cu/macos.mjs',
      'evals/cu/plan.json',
      'evals/cu/macos',
      'crates/picidae-native/src',
      'crates/picidae-native/build.rs',
      'crates/picidae-native/Cargo.toml',
      'crates/picidae-native/Cargo.lock',
      'package-lock.json',
    ],
    { cwd: repo, encoding: 'utf8' },
  )
    .trim()
    .split('\n')
    .sort()
  return Object.fromEntries(paths.map(p => [p, hash(join(repo, p))]))
}
function freeze(root) {
  const bin = join(root, 'bin')
  mkdirSync(bin, { mode: 0o700, recursive: true })
  const fixture = join(repo, 'evals/cu/macos/Fixture.swift')
  const main = join(bin, 'main.swift')
  copyFileSync(fixture, main)
  for (const [name, files] of [
    ['Fixture', [fixture]],
    ['Catalog', ['-D', 'CATALOG', main, join(repo, 'evals/cu/macos/Catalog.swift')]],
  ]) {
    execFileSync('xcrun', ['swiftc', '-swift-version', '6', '-warnings-as-errors', ...files, '-o', join(bin, name)], {
      stdio: 'inherit',
    })
  }
  copyFileSync(join(repo, 'crates/picidae-native/target/release/picidae-native'), join(bin, 'picidae-native'))
  const hashes = Object.fromEntries(['picidae-native', 'Fixture', 'Catalog'].map(name => [name, hash(join(bin, name))]))
  save(join(root, 'frozen.json'), { hashes, inputs: inputHashes(), plan: releasePlan })
}

export function checkRelease(root) {
  const frozen = read(join(root, 'frozen.json'))
  if (
    JSON.stringify(releasePlan) !== JSON.stringify(frozen.plan) ||
    JSON.stringify(inputHashes()) !== JSON.stringify(frozen.inputs)
  )
    throw Error('Frozen source mismatch')
  for (const [name, wanted] of Object.entries(frozen.hashes)) {
    if (hash(join(root, 'bin', name)) !== wanted) throw Error('Frozen executable mismatch')
  }
  return frozen
}

function run(root, selection) {
  if (process.env.TERM_PROGRAM !== 'Apple_Terminal' || !process.stdin.isTTY)
    throw Error('Run in dedicated Apple Terminal')
  const binary = join(root, 'bin/picidae-native')
  const caps = JSON.parse(execFileSync(binary, ['capabilities']))
  if (!caps.accessibility || !caps.vision || caps.captureBackend !== 'SCStream')
    throw Error('Terminal permissions unavailable')
  const automatic = selection === 'auto'
  const plan = releasePlan.filter(t => (automatic ? !t.manual : t.id === selection))
  if (!plan.length) throw Error('Unknown trial')
  for (const t of plan) {
    const frozen = checkRelease(root)
    const out = join(root, t.id)
    if (existsSync(join(out, 'report.json')) && automatic) continue
    if (existsSync(out)) throw Error('Existing trial ' + t.id)
    console.log('Launching ' + t.id)
    const res = spawnSync(process.execPath, [join(repo, 'evals/cu/macos.mjs'), ...t.args.split(' '), '--out', out], {
      stdio: 'inherit',
      cwd: repo,
      timeout: t.manual ? 540000 : 120000,
      env: { ...process.env, PICIDAE_NATIVE_BIN: binary, PICIDAE_FROZEN_FIXTURE: join(root, 'bin', t.fixture) },
    })
    if (res.error || res.signal) throw res.error ?? Error(res.signal)
    const r = read(join(out, 'report.json'))
    if (
      r.version.workerSha256 !== frozen.hashes['picidae-native'] ||
      r.version.fixtureSha256 !== frozen.hashes[t.fixture]
    )
      throw Error('Mismatched binary')
    if (!r.passed || res.status !== 0) process.exitCode = 1
    if (pauseForCapture(r) || r.workerExit?.code === 2 || r.workerExit?.signal)
      throw Error('Paused after alert or shutdown failure')
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, path, selection] = process.argv.slice(2)
  if (!path) throw Error('Expected release directory')
  const root = resolve(path)
  if (command === 'freeze') freeze(root)
  else if (command === 'check') checkRelease(root)
  else if (command === 'run') run(root, selection)
  else throw Error('Use freeze, check, or run with auto or one explicit trial ID')
}
