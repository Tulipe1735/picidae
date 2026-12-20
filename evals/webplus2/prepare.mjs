import {execFileSync} from 'node:child_process'
import {existsSync,mkdirSync,readFileSync} from 'node:fs'
const cases=JSON.parse(readFileSync(new URL('./cases.json',import.meta.url)))
const study='webplus2'
for(const c of cases){
  const dir='runs/'+study+'/'+c.id
  mkdirSync(dir,{recursive:true})
  const git=(...args)=>execFileSync('git',args,{cwd:dir,encoding:'utf8'}).trim()
  if(!existsSync(dir+'/.git/FETCH_HEAD')){
    git('init','-q')
    git('fetch','--depth=2','https://github.com/'+c.repo+'.git',c.fixed)
  }
  if(git('rev-parse',c.fixed+'^1')!==c.parent)throw Error(c.id)
  for(const side of ['parent','fixed']){
    const cwd=dir+'/'+side
    if(!existsSync(cwd))git('worktree','add','--detach',side,c[side])
    if(git('-C',side,'rev-parse','HEAD')!==c[side]||git('-C',side,'status','--porcelain'))throw Error(cwd)
    if(c.build&&!existsSync(cwd+'/dist/index.html')){
      execFileSync('npm',['ci','--ignore-scripts','--no-audit','--no-fund'],{cwd,stdio:'inherit'})
      if(c.build==='vite')execFileSync('npm',['run','build'],{cwd,stdio:'inherit'})
      else if(c.build==='vue-cli')execFileSync('npm',['run','build'],{cwd,stdio:'inherit',env:{...process.env,NODE_OPTIONS:'--openssl-legacy-provider'}})
      else throw Error('Unknown build '+c.build)
    }
  }
}
