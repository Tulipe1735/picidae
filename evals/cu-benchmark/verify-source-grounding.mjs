import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { repository } from '../../src/source.ts'

const cache = process.env.CU_BENCH_CACHE || join(homedir(), '.cache', 'picidae-cu')
const todoDist = join(cache, 'src', 'todomvc', 'examples', 'javascript-es5', 'dist')
if (!existsSync(join(todoDist, 'index.html'))) {
  throw Error(`Pinned TodoMVC source not found at ${todoDist}. Run bash evals/cu-benchmark/setup.sh first.`)
}

const temp = mkdtempSync(join(tmpdir(), 'picidae-todomvc-src-'))
try {
  cpSync(todoDist, temp, { recursive: true })
  execFileSync('git', ['init', '-q'], { cwd: temp })
  execFileSync('git', ['config', 'user.email', 'bench@picidae.local'], { cwd: temp })
  execFileSync('git', ['config', 'user.name', 'Picidae Benchmark'], { cwd: temp })
  execFileSync('git', ['add', '.'], { cwd: temp })
  execFileSync('git', ['commit', '-q', '-m', 'pinned todomvc dist'], { cwd: temp })

  const repo = repository(temp)
  const inv = repo.inventory()
  const targets = new Set(inv.controls.map(c => c.target))
  const required = ['All', 'Active', 'Completed', 'Clear completed', 'What needs to be done?']
  for (const label of required) {
    assert.ok(targets.has(label), `Expected src/source.ts to extract "${label}" from pinned TodoMVC index.html`)
  }
  const hits = repo.search(['Active', 'Completed', 'Clear completed'])
  assert.equal(hits[0]?.file, 'index.html', 'Expected index.html to rank #1 in deterministic retrieval')
  const bindings = repo.bindings('index.html')
  for (const label of ['All', 'Active', 'Completed', 'Clear completed']) {
    assert.ok(
      bindings.some(b => b.text.includes(label)),
      `Expected bindings('index.html') to cite "${label}"`,
    )
  }
  console.log(
    JSON.stringify(
      {
        ok: true,
        source: todoDist,
        filesIndexed: repo.count,
        rank1File: hits[0].file,
        extractedControls: required,
        bindingRows: bindings.length,
      },
      null,
      2,
    ),
  )
} finally {
  rmSync(temp, { recursive: true, force: true })
}
