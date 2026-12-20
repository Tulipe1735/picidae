import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { sha } from '../src/source.ts'

const load = name => JSON.parse(readFileSync(new URL('../results/e2-sol/collaboration/'+name+'.json', import.meta.url)))
const manifest = load('manifest')
const { manifestHash, rows } = load('results')

test('paired collaboration trial covers every build and both executors without dropping failures', () => {
  assert.equal(sha(JSON.stringify(manifest)),manifestHash)
  assert.equal(rows.length,60)
  for(const name of ['base','input','precision','merged','self','peer']){
    const group=rows.filter(row=>row.name===name)
    assert.equal(new Set(group.map(row=>row.build)).size,1)
    for(const c of manifest.cases){
      const pair=group.filter(row=>row.id===c.id)
      assert.deepEqual(pair.map(row=>row.engine).sort(),['picidae','playwright'])
      for(const row of pair){
        assert.equal(row.witness,row.actual===c.check.expected)
        assert.equal(row.status,row.errors.length?'BLOCKED':row.oracle)
      }
    }
  }
})

test('development calls overlap within each stage and reviews follow both drafts',()=>{
  const draftEnd=Math.max(load('draft0').finished,load('draft1').finished)
  for(const arm of ['draft','self','peer']){
    const a=load(arm+0), b=load(arm+1)
    assert.ok(Math.max(a.started,b.started)<Math.min(a.finished,b.finished))
    if(arm!=='draft')assert.ok(Math.min(a.started,b.started)>=draftEnd)
    for(const dev of [a,b]){
      assert.ok(dev.answer.handoff.trim())
      assert.equal(dev.usage.calls,1)
    }
  }
})
