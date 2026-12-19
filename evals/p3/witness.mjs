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
       for(const t of c.clicks.split(' '))await button(page,t).last().click()
       row[side]=await readWitness(page,dialogs,c)
       if(errors.length)row[side+'Errors']=errors
     }catch(e){row[side+'Error']=e.message.slice(0,200)}
     finally{await ctx.close()}
   }
   row.eligible=row.parent!=null&&(c.negative?row.parent===c.expected:row.parent!==c.expected)&&row.fixed===c.expected&&!row.parentErrors&&!row.fixedErrors
   console.log(row)
   out.push(row)
 }
 writeFileSync('results/p3/witness.json',JSON.stringify(out,null,2)+'\n')
}finally{await browser.close()}
