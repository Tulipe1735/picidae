import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { cpus, release, tmpdir, totalmem } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)
const count = Number(process.env.TRIALS || 8)
if (!Number.isSafeInteger(count) || count < 8 || count%8) throw Error('TRIALS must be a positive multiple of 8')
const out = process.env.RQ3_OUT || 'runs/concurrency-' + Date.now()
for (const name of ['xvfb-run','Xvfb','openbox','xdotool','dbus-run-session','xauth'])
  await run('which',[name]).catch(()=>{throw Error('Missing '+name+'; see reproduce/README.md')})
await run('/usr/bin/python3',['-c','import gi,PIL,Xlib; gi.require_version("Atspi","2.0"); from gi.repository import Atspi'])
await run('crates/picidae-native/target/release/picidae-native',['--version'])
mkdirSync('runs',{recursive:true})
mkdirSync(out)
const hardware = {cpu:cpus()[0].model,logical:cpus().length,memory:totalmem(),kernel:release()}
const results = []
async function trial(n, i, scenario) {
  const dir = mkdtempSync(join(tmpdir(),'cu-perf-'))
  const marker = 'P'+randomBytes(4).toString('hex')
  const start = performance.now()
  let row
  try {
    await run('bash',['evals/cu-perf/session.sh',dir,scenario,'rust',String(i),'unused'],
      {env:{...process.env,PICIDAE_TRIAL_MARKER:marker},timeout:90000})
    row=JSON.parse(readFileSync(join(dir,'result.json')))
  } catch(error) {
    row={pass:false,error:error.message.slice(-1200)}
  } finally {
    rmSync(dir,{recursive:true,force:true,maxRetries:5})
  }
  const record={n,i,scenario,marker,ms:performance.now()-start,...row}
  appendFileSync(join(out,'trials.jsonl'),JSON.stringify(record)+'\n')
  return record
}
for (const scenario of ['tier1-semantic','tier2-canvas-restore']) {
  for (const n of [1,2,4,8]) {
    const start = performance.now(), rows=[]
    for(let i=0;i<count;i+=n)
      rows.push(...await Promise.all(Array.from({length:n},(_,j)=>trial(n,i+j,scenario))))
    const seconds=(performance.now()-start)/1000
    const latency=rows.map(r=>r.ms).sort((a,b)=>a-b)
    const passed=rows.filter(r=>r.pass).length
    const summary={scenario,n,count,passed,seconds,passedPerSecond:passed/seconds,
      correctState:rows.filter(r=>r.observedTitle===r.marker && r.verdicts?.length===2 &&
        r.verdicts.every(v=>v.status==='PASS')).length,
      typingOverlap:rows.filter(r=>r.typedBefore>0 && r.typedDuring<48).length,
      peakWorkerRssKb:Math.max(...rows.map(r=>r.peakRssKb||0))||null,
      p50:latency[Math.ceil(count*.5)-1],p95:latency[Math.ceil(count*.95)-1],
      focusLoss:rows.filter(r=>r.focusChanges>0).length,
      foreignMarkers:rows.filter(r=>rows.some(other=>r!==other && r.observedTitle===other.marker)).length,
      missingTitle:rows.filter(r=>!r.observedTitle).length,errors:rows.filter(r=>r.error).length}
    results.push(summary)
    console.log(summary)
    writeFileSync(join(out,'summary.json'),JSON.stringify({hardware,results},null,2))
    if(summary.errors===count) throw Error('All sessions failed. See '+out+'/trials.jsonl')
  }
}
console.log(out)
if(results.some(r=>r.errors)) process.exitCode=1
