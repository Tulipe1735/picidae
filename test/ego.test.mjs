import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {audit,fixtureAudit,trials} from '../evals/ego/analyze.mjs'
import {runWebReplay} from '../src/replay.ts'
import summary from '../results/ego/summary.json' with {type:'json'}

test('Ego archive reproduces the paired verdicts, witnesses, Space probes and rechecks',()=>{
 assert.deepEqual({...audit(),fixtures:fixtureAudit()},summary)
 assert.equal(summary.comparisons,18)
 assert.equal(summary.identical,18)
 assert.equal(summary.stable,18)
 assert.equal(summary.unchanged,9)
 assert.equal(summary.spuriousRecovery,0)
 for(const r of summary.rounds)assert.deepEqual(r.confirmed,summary.baseline)
})
test('Space audit requires input integrity on both versions and rejects missing data',()=>{
 const rows=trials()
 const x=rows.find(r=>r.id==='dec1'&&r.round===3&&r.side==='parent')
 x.typing.received=x.typing.received.slice(1)
 assert.equal(audit(rows).parallel.joint,summary.parallel.joint-1)
 x.typing.received=x.typing.sent
 x.typing.blur++
 assert.equal(audit(rows).parallel.intact,summary.parallel.intact-1)
 assert.throws(()=>audit(rows.slice(1)))
})
test('Default Web failures cannot fall back to Playwright or count as repairs',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'picidae-ego-'))
 const bin=process.env.EGO_BROWSER
 t.after(()=>{
  if(bin===undefined)delete process.env.EGO_BROWSER
  else process.env.EGO_BROWSER=bin
  rmSync(dir,{recursive:true,force:true})
 })
 process.env.EGO_BROWSER=join(dir,'missing-executable')
 const plan=join(dir,'plan.json')
 writeFileSync(plan,JSON.stringify({version:1,intent:'submit',cases:[{steps:[{op:'click',target:'Submit'}],checks:[{kind:'noRequest'}]}]}))
 const opts={plan,out:join(dir,'report'),dist:dir,widths:'1000'}
 const result=await runWebReplay({...opts,quiet:true})
 assert.equal(result.webBackend,'ego')
 assert.equal(result.verified,false)
 assert.equal(result.results[0].errorCode,'ENV_BLOCKED')
 assert.deepEqual(result.recovered,[])
 const recheck=join(dir,'previous.json')
 const baseline=JSON.parse(readFileSync(join(opts.out,'report.json')))
 baseline.results=[{id:'1-1000',status:'FAIL'}]
 delete baseline.webBackend
 writeFileSync(recheck,JSON.stringify(baseline))
 await assert.rejects(runWebReplay({...opts,recheck}),/Incompatible baseline/)
 await assert.rejects(runWebReplay({...opts,webBackend:'unknown'}),/Invalid --web-backend/)
})
