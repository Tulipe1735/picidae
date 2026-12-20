import {chromium} from 'playwright-core'
import {findChromeExecutable} from '../../src/executor.ts'
import {existsSync, readFileSync} from 'node:fs'
import {join} from 'node:path'
import {spawn} from 'node:child_process'
import {once} from 'node:events'

const root=process.argv[2]
const json=(folder,file)=>JSON.parse(readFileSync(join(root,folder,file),'utf8'))
const plan=json('clean','plan.json')
const c=plan.cases[0]
const paired=existsSync(join(root,'fault/report.json'))
const runs=(paired?['fault','clean']:['clean']).map(folder=>{
  const report=json(folder,'report.json')
  return {folder,report,row:report.results[0]}
})
const esc=s=>String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
const browser=await chromium.launch({executablePath:findChromeExecutable(),chromiumSandbox:true})
const page=await browser.newPage({viewport:{width:1600,height:900}})
const fps=12
const proc=spawn('ffmpeg',['-y','-loglevel','error','-f','image2pipe','-c:v','png','-framerate',String(fps),'-i','-','-c:v','libx264','-threads','3','-preset','veryfast','-crf','16','-pix_fmt','yuv420p','-movflags','+faststart',join(root,'demo.mp4')],{stdio:['pipe','ignore','inherit']})
const done=once(proc,'exit')
const styles=`
*{box-sizing:border-box}body{margin:0;background:#0c1c31;color:#f7fafc;font:26px "Noto Sans CJK SC",sans-serif}
header,footer{display:flex;align-items:center;justify-content:space-between;padding:0 62px}
header{height:98px;border-bottom:1px solid #32435a}header b{font:bold 38px Arial;letter-spacing:-1px}
small,code{font:23px monospace;color:#90ade0}em{color:#ffad68;font-style:normal}main{height:702px;display:grid;grid-template-columns:580px 1fr;gap:48px;align-items:center;padding:0 62px}
h1{font-size:47px;margin:22px 0 26px;line-height:1.28}p{line-height:1.7;color:#c3d1e4;margin:14px 0}
article{border:1px solid #334c68;padding:38px;background:#142942;border-radius:20px;overflow:hidden}
article p{font-size:29px;line-height:1.8;color:#fff;overflow-wrap:anywhere}
li{list-style:none;padding:16px 0;border-bottom:1px solid #354860;overflow-wrap:anywhere}li b{float:right}
.PASS{color:#6ce4be}.FAIL,.BLOCKED{color:#ff927c}.active{color:#ffb265;font-weight:700}
footer{height:100px;background:#132944;font-size:28px}
.shot{height:668px;overflow:hidden;border-radius:18px;position:relative;background:#fff}
.shot img{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:1440px}
.dot{position:absolute;width:38px;height:38px;transform:translate(-50%,-50%);border-radius:50%;border:5px solid #f17824;background:#ffa24b50;box-shadow:0 0 0 8px #f1782433}
`
async function scene(seconds,stage,title,description,content,caption){
  await page.setContent(`<meta charset="utf-8"><style>${styles}</style>
  <header><b><em>▰</em> Picidae</b><small>ONLINE MALL &nbsp; / &nbsp; ${esc(plan.intentId)}</small></header>
  <main><div><code>${esc(stage)}</code><h1>${esc(title)}</h1>${description}</div>${content}</main>
  <footer><span>${esc(caption)}</span><small>WEB &nbsp;·&nbsp; ${esc(plan.revision?.slice(0,7))}</small></footer>`)
  await page.evaluate(()=>document.fonts.ready)
  const frame=await page.screenshot()
  for(let i=0;i<Math.round(seconds*fps);i++) if(!proc.stdin.write(frame)) await once(proc.stdin,'drain')
}
function checks(list){
  return list.map(x=>`<li><b class="${esc(x.status)}">${esc(x.status)}</b>${esc(x.kind)} &nbsp; ${esc(x.expected)}</li>`).join('')
}
try {
  await scene(6,'01  /  intent.md','商家登录异常测试','<p>从一条自然语言需求开始。<br>Picidae 先提取操作和验收条件。</p>',`<article><code>intent.md</code><p>${esc(plan.intent)}</p></article>`,'用测试账号演示，密码为虚构数据。')
  await scene(5,'02  /  plan.json','从源码定位控件',`<p>先固定断言，再把操作绑定到路由和控件。</p>${checks(c.checks)}`,`<article><code>${esc(c.path)}</code>${c.steps.map((s,i)=>`<li>${esc(s.op)} &nbsp; <em>${esc(s.target)}</em><br><small>${esc(c.citations?.[i+1])}</small></li>`).join('')}</article>`,'计划记录了每个控件对应的源码位置。')
  for(const {folder,row,report} of runs){
    const fault=folder==='fault'
    const title=fault?'注入错误的副本':paired?'原版重新执行':'浏览器执行'
    const stage=fault?'03  /  REPLAY':paired?'04  /  RECHECK':'03  /  REPLAY'
    const shot=(i,point)=>{
      const src=readFileSync(join(root,folder,row.screenshots[i])).toString('base64')
      const mark=point?.x!=null?`<div class="dot" style="left:calc(50% + ${(point.x-600)*1.2}px);top:calc(50% + ${(point.y-450)*1.2}px)"></div>`:''
      return `<div class="shot"><img src="data:image/png;base64,${src}">${mark}</div>`
    }
    const actions=i=>c.steps.map((s,j)=>`<li class="${i===j?'active':''}">${j+1} &nbsp; ${esc(s.op)} &nbsp; ${esc(s.target)}</li>`).join('')
    if(!row.screenshots.length) throw Error('No browser screenshots available for this case')
    await scene(2.5,stage,title,actions(-1),shot(0),fault?'只在构建副本里把提示的「11 位」改成「10 位」。':paired?'使用同一份 plan.json 在原版回放，断言保持不变。':'进入 '+c.path)
    for(let i=0;i<Math.min(row.actions.length,row.screenshots.length-1);i++){
      const a=row.actions[i]
      const caption=(a.op==='fill'?'填写 ':a.op==='click'?'点击 ':a.op+' ')+a.target
      await scene(.75,stage,title,actions(i),shot(i,a),caption)
      if(i+1<row.screenshots.length-1) await scene(fault?1.6:1,stage,title,actions(i),shot(i+1),caption)
    }
    const msg=row.checks.find(x=>x.kind==='appears')?.actual
    const detail=Array.isArray(msg)?msg.at(-1):row.errors[0]
    await scene(5,stage,title+' · '+row.status,`<p>${esc(detail)}</p>${checks(row.checks)}<p>操作期间记录的请求数 &nbsp; ${row.requests.length}</p><small>plan &nbsp; ${esc(report.planHash.slice(0,14))}</small>`,shot(row.screenshots.length-1),report.recovered?.length?'复验通过。报告将先前失败的用例标记为 recovered。':'逐项检查新增提示和网络请求。')
  }
} finally {
  proc.stdin.end()
  await browser.close()
}
if((await done)[0]!==0) throw Error('ffmpeg failed')
