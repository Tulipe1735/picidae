import {execFileSync} from 'node:child_process'
import {existsSync,mkdirSync} from 'node:fs'
import cases from './cases.json' with {type:'json'}

for(const c of cases){
  const dir='runs/webplus/'+c.id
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
    if(c.id==='cart'&&!existsSync(cwd+'/dist/index.html')){
      execFileSync('npm',['ci','--ignore-scripts','--no-audit','--no-fund'],{cwd})
      execFileSync('node',['node_modules/vite/bin/vite.js','build'],{cwd})
    }
  }
}
for(const side of ['parent','fixed']){
  execFileSync('runs/webplus/cart/parent/node_modules/.bin/esbuild',['runs/webplus/inline/'+side+'/src/app.js','--loader:.js=jsx','--outfile=runs/webplus/'+side+'.js'])
}
