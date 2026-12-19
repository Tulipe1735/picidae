import {makeSite} from '../../src/site.ts'
import {resolve} from 'node:path'

export function siteFor(c,side){
  return makeSite({dist:resolve('runs/p0',c.id,side)})
}
export async function open(browser,c,side){
  const site=siteFor(c,side)
  const ctx=await browser.newContext({viewport:process.env.P0_DISPLAY?null:{width:1000,height:800},serviceWorkers:'block',reducedMotion:'reduce'})
  const page=await ctx.newPage()
  page.setDefaultTimeout(1800)
  const errors=[],dialogs=[]
  page.on('pageerror',e=>errors.push(e.message))
  page.on('dialog',async d=>{dialogs.push(d.message());await d.dismiss()})
  await site.attach(ctx,{started:true,requests:[],startup:[],errors,dialogs})
  await page.goto(site.host+'/'+(c.entry||''),{timeout:10000})
  return {ctx,page,errors,dialogs}
}
export function button(page,target){
  if(target.startsWith('#'))return page.locator('[id='+JSON.stringify(target.slice(1))+']')
  return page.getByText(target,{exact:true}).and(page.locator('button,btn,span,[role=button],.btn,div,a')).filter({visible:true})
}
export async function readWitness(page,dialogs,c){
  if(c.witness==='dialog')return dialogs.at(-1)||''
  return page.locator(c.witness).evaluate(el=>(el.value??el.innerText).trim())
}
