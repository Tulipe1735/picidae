import {execFileSync} from 'node:child_process'
import {mkdirSync,existsSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import cases from './cases.json' with {type:'json'}
for(const c of cases){
  const root='runs/p0/'+c.id
  mkdirSync(root,{recursive:true})
  const git=(...args)=>execFileSync('git',['-C',root,...args])
  if(!existsSync(root+'/.git/FETCH_HEAD')){
    git('init','-q')
    git('fetch','-q','--depth=2','https://github.com/'+c.repo+'.git',c.fixed)
  }
  const parent=git('rev-parse',c.fixed+'^1').toString().trim()
  if(c.parent && parent!==c.parent) throw Error(c.id)
  c.parent=parent
  for(const side of ['parent','fixed']){
    const prefix=c.dir?c.dir+'/':''
    const dest=join(root,side)
    for(const path of git('ls-tree','-rz','--name-only',c[side]).toString().split('\0')){
      if(!path.startsWith(prefix)||!/[.](html|css|js|svg|png|ico|woff2?|wav|mp3)$/i.test(path))continue
      const file=join(dest,path.slice(prefix.length))
      mkdirSync(join(file,'..'),{recursive:true})
      writeFileSync(file,git('show',c[side]+':'+path))
    }
  }
}
if(process.argv.includes('--pin'))writeFileSync('evals/p0/cases.json',JSON.stringify(cases,null,2)+'\n')
