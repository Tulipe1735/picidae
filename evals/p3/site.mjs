import {makeSite} from '../../src/site.ts'
import {resolve} from 'node:path'

export function siteFor(c,side){
  return makeSite({dist:resolve('runs/p3/sites',c.id,side,c.dir||'.')})
}
export async function open(browser,c,side,path='/'+(c.entry||'')){
  const site=siteFor(c,side)
  const ctx=await browser.newContext({viewport:process.env.P0_DISPLAY?null:{width:1000,height:800},serviceWorkers:'block',reducedMotion:'reduce'})
  const page=await ctx.newPage()
  page.setDefaultTimeout(1800)
  const errors=[],dialogs=[]
  page.on('pageerror',e=>errors.push(e.message))
  page.on('dialog',async d=>{dialogs.push(d.message());await d.dismiss()})
  await site.attach(ctx,{started:true,requests:[],startup:[],errors,dialogs})
  // Only external typography is optional. Continue to block all remote traffic.
  await ctx.route(/^https:\/\/(fonts\.googleapis\.com|fonts\.cdnfonts\.com)\/css/,route=>route.fulfill({contentType:'text/css',body:''}))
  await page.goto(site.host+path,{timeout:10000})
  return {ctx,page,errors,dialogs}
}
export function button(page,target){
  if(target.startsWith('#'))return page.locator('[id='+JSON.stringify(target.slice(1))+']')
  return page.getByText(target,{exact:true}).and(page.locator('button,btn,span,[role=button],.btn,div,a,td')).filter({visible:true})
}
export async function readWitness(page,dialogs,c){
  if(c.witness==='dialog')return dialogs.at(-1)||''
  if(c.witness==='.container-result')return page.locator(c.witness).inputValue()
  return (await page.locator(c.witness).innerText()).trim()
}
