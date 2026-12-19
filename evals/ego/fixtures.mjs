import {mkdirSync,writeFileSync,readFileSync} from 'node:fs'
import {runWebReplay} from '../../src/replay.ts'
import assert from 'node:assert/strict'
const dir=process.argv[2]
mkdirSync(dir)
const put=(file,obj)=>writeFileSync(dir+'/'+file,JSON.stringify(obj)+'\n')
const plan=dir+'/plan.json',dist=dir+'/site',mocks=dir+'/mocks.json'
mkdirSync(dist)
const step=(op,target,value='')=>({op,target,value})
const check=(kind,expected='',target='')=>({kind,expected,target})
const scenarios=[
 ['Form',[step('fill','Name','Picidae'),step('select','City','Paris'),step('click','Accept'),step('click','Preview'),step('wait','','Ready')],[check('value','Picidae','Name'),check('value','fr','City'),check('checked','true','Accept'),check('path','/preview'),check('exact','Ready'),check('noRequest')]],
 ['Request',[step('click','Save')],[check('request','POST /save'),check('appears','Saved')]],
 ['Hidden submission',[step('click','Reject')],[check('exact','Invalid'),check('noRequest')]],
 ['Dialog',[step('click','Alert')],[check('appears','Warning')]],
 ['Keyboard',[step('fill','Name','Typed'),step('press','','Enter')],[check('appears','Typed')]],
 ['Missing',[step('click','Absent')],[check('noRequest')]],
]
put('plan.json',{version:1,intent:'Ego replay contract probes',cases:scenarios.map(([scenario,steps,checks])=>({scenario,path:'/',steps,checks}))})
put('mocks.json',{routes:[{path:'/save',method:'POST',json:{msg:'Saved'},once:true}]})
const render=bug=>writeFileSync(dist+'/index.html',`<!doctype html><meta charset="utf-8">
<input aria-label="Name" onkeydown="if(event.key==='Enter')msg.textContent=this.value">
<select aria-label="City"><option value="cn">Shanghai</option><option value="fr">Paris</option></select>
<label><input type=checkbox>Accept</label>
<button onclick="history.pushState({},'', '/preview');setTimeout(()=>msg.textContent='Ready',70)">Preview</button>
<button onclick="fetch('/save',{method:'POST'}).then(r=>r.json()).then(x=>msg.textContent=x.msg)">Save</button>
<button onclick="msg.textContent='Invalid';${bug?"fetch('/silent',{method:'POST'})":''}">Reject</button>
<button onclick="alert('Warning')">Alert</button>
<p id="msg"></p>`)
const reports=[]
for(const variant of ['bug','fixed']){
 render(variant==='bug')
 const recheck=variant==='fixed'?dir+'/bug/report.json':undefined
 const report=await runWebReplay({out:dir+'/'+variant,plan,dist,mocks,recheck,widths:'1000,390'})
 reports.push(report)
}
const base=JSON.parse(readFileSync(dir+'/bug/report.json'))
const incompatible=[]
for(const change of [{webBackend:'playwright'},{planHash:'wrong'},{mocksHash:'wrong'},{height:800},{widths:[390,1000]},{results:[...base.results].reverse()},{origin:'https://example.invalid'},{model:'other'}]){
 put('wrong.json',{...base,...change})
 await assert.rejects(runWebReplay({plan,dist,mocks,widths:'1000,390',out:dir+'/rejected',recheck:dir+'/wrong.json'}),/Incompatible baseline/)
 incompatible.push(Object.keys(change)[0])
}
put('fixtures.json',{reports,incompatible})
