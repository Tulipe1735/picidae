import {execFileSync} from 'node:child_process'
import {mkdirSync,existsSync,writeFileSync} from 'node:fs'
import {resolve} from 'node:path'
import cases from './cases.json' with {type:'json'}
for(const c of cases){
 const root=resolve('runs/p3',c.repoDir||c.id)
 mkdirSync(root,{recursive:true})
 const git=(cwd,...args)=>execFileSync('git',['-C',cwd,...args],{encoding:'utf8'}).trim()
 if(!existsSync(root+'/.git'))git(root,'init','-q')
 try{git(root,'rev-parse','--verify',c.fixed+'^1')}catch{
   git(root,'fetch','-q','--depth=2','https://github.com/'+c.repo+'.git',c.fixed)
 }
 c.fixed=git(root,'rev-parse',c.fixed)
 const parent=git(root,'rev-parse',c.fixed+'^1')
 if(c.parent&&parent!==c.parent)throw Error('Wrong parent '+c.id)
 c.parent=parent
 for(const side of ['parent','fixed']){
   const dest=resolve('runs/p3/sites',c.id,side)
   if(!existsSync(dest)){
     git(root,'clone','--shared','--no-checkout','-q',root,dest)
     git(dest,'-c','core.autocrlf=false','checkout','--detach','-q',c[side])
   }
   if(git(dest,'rev-parse','HEAD')!==c[side]||git(dest,'status','--porcelain'))throw Error('Dirty snapshot '+dest)
 }
}
if(process.argv.includes('--pin'))writeFileSync('evals/p3/cases.json',JSON.stringify(cases,null,2)+'\n')
