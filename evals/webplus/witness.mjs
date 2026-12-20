import {chromium} from 'playwright-core'
import cases from './cases.json' with {type:'json'}
import {open,button,readWitness} from './site.mjs'
import {writeFileSync} from 'node:fs'
const browser=await chromium.launch({executablePath:process.env.CHROME})
const out=[]
try {
 for(const c of cases){
   const row={id:c.id}
   for(const side of ['parent','fixed']){
     const {page,ctx,errors,dialogs}=await open(browser,c,side)
     try{
       for(const t of c.clicks)await button(page,t).click()
       row[side]=await readWitness(page,dialogs,c)
       if(errors.length)row[side+'Errors']=errors
     }catch(e){row[side+'Error']=e.message.slice(0,200)}
     finally{await ctx.close()}
   }
   const matches=x=>Array.isArray(x)?x.includes(c.expected):x===c.expected
   row.eligible=row.parent!=null&&!matches(row.parent)&&matches(row.fixed)&&!row.parentErrors&&!row.fixedErrors
   console.log(row)
   out.push(row)
 }
 writeFileSync('results/webplus/witness.json',JSON.stringify(out,null,2)+'\n')
}finally{await browser.close()}
