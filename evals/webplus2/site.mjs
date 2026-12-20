import {makeSite} from '../../src/site.ts'
import {resolve} from 'node:path'
export function siteFor(c,side){
  return makeSite({dist:resolve('runs/webplus2',c.id,side,'dist')})
}
export async function open(browser,c,side,path){
  const site=siteFor(c,side)
  const ctx=await browser.newContext({viewport:process.env.P0_DISPLAY?null:{width:1000,height:800},serviceWorkers:'block',reducedMotion:'reduce'})
  const page=await ctx.newPage()
  page.setDefaultTimeout(1800)
  const errors=[],dialogs=[]
  page.on('pageerror',e=>errors.push(e.message))
  page.on('dialog',async d=>{dialogs.push(d.message());await d.dismiss()})
  await site.attach(ctx,{started:true,requests:[],startup:[],errors,dialogs})
  await ctx.route(/^https:\/\/(fonts.googleapis.com|cdn.jsdelivr.net|kit.fontawesome.com|fonts.gstatic.com)\//,route=>route.fulfill({body:'',contentType:route.request().resourceType()==='script'?'application/javascript':'text/css'}))
  await ctx.route(/\/primitive-ui\/dist\/css\/main\.css$/,route=>route.fulfill({body:'',contentType:'text/css'}))
  await ctx.route(/\/Inter-regular\.ttf$/,route=>route.fulfill({body:'',contentType:'font/ttf'}))
  await page.goto(site.host+(path??'/'+(c.entry||'')),{timeout:10000})
  return {ctx,page,errors,dialogs}
}
export {button} from '../p0/site.mjs'
export async function readWitness(page,dialogs,c){
  if(c.witness==='dialog')return dialogs.at(-1)||''
  return (await page.locator(c.witness).innerText()).split('\n').map(s=>s.trim()).filter(Boolean)
}
