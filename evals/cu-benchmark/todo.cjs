// Run the pinned TodoMVC distribution locally with a native quick-action palette.
const { app, BrowserWindow, session } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const readline = require('node:readline')
const [id, variant] = process.argv.slice(-2)
const bug = variant === 'mutant' ? id : ''
const src = path.join(process.env.CU_BENCH_CACHE, 'src/todomvc/examples/javascript-es5/dist')
const dest = fs.mkdtempSync(path.join(process.env.HOME, 'todo-'))
const get = name => fs.readFileSync(path.join(src, name), 'utf8')
for (const name of ['helpers', 'store', 'model', 'template', 'view', 'controller']) {
  let code = get(name + '.js')
  if (name === 'controller' && bug === 'B4')
    code = code.replace(
      '                self.removeItem(item.id);',
      '                if (item.id !== 1) self.removeItem(item.id);',
    )
  fs.writeFileSync(path.join(dest, name + '.js'), code)
}
const html = get('index.html')
  .replace(/<title>.*?<\/title>/, '<title>TodoMVC</title>')
  .replace(/<link .*?>/g, '')
  .replace('<script src="base.js"></script>', '')
  .replace('<script src="app.js"></script>', '<output></output><script src="host.js"></script>')
  .replace(
    '</head>',
    `<style>
  body{font:20px sans-serif;background:#f6f7fa;color:#17263c;margin:20px}
  .info,.toggle-all-container,.new-todo,.destroy,.todo-count{display:none}
  h1{margin:0;font-size:26px}ul{padding:0;list-style:none}
  .view{padding:6px}input{width:20px;height:20px;margin-right:16px}
  .completed label{text-decoration:line-through}
  .filters{display:flex;gap:12px}
  button,a{display:block;background:#1e5091;padding:12px 18px;border:0;border-radius:6px;color:white;font:18px sans-serif;text-decoration:none}
  .selected{background:#146754}output{display:block;margin-top:18px;font-weight:bold}
  </style></head>`,
  )
fs.writeFileSync(path.join(dest, 'index.html'), html)
fs.writeFileSync(
  path.join(dest, 'host.js'),
  get('app.js').replace(
    'var todo = new Todo("javascript-es5");',
    `
    var todo = new Todo("javascript-es5");
    const c=todo.controller
    const bug=${JSON.stringify(bug)}
    c.setView('')
    c.addItem('Bread')
    c.addItem('Tea')
    c.toggleComplete(2,true)
    function status(){
      const filter=document.querySelector('.filters .selected').textContent
      document.querySelector('output').textContent=filter+': '+document.querySelectorAll('.todo-list li').length+' shown'
    }
    window.quick=action=>{
      if(action==='Complete all'){
        if(bug==='B1')c.toggleAll(false)
        else if(bug!=='B5'||c._activeRoute!=='active')c.toggleAll(true)
      }
      if(action==='Reopen all'&&bug!=='B2')c.toggleAll(false)
      if(action==='Add milk'){
        c.addItem('Milk')
        if(bug==='B3')c.toggleComplete(3,true)
      }
      status()
    }
    new MutationObserver(status).observe(document.querySelector('.todoapp'),{childList:true,subtree:true,attributes:true})
    status()
`,
  ),
)
let win
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((req, done) => done({ cancel: !req.url.startsWith('file:') }))
  win = new BrowserWindow({
    width: 560,
    height: 384,
    useContentSize: true,
    resizable: false,
    autoHideMenuBar: true,
    show: false,
  })
  win.removeMenu()
  await win.loadFile(path.join(dest, 'index.html'))
  win.show()
  readline.createInterface({ input: process.stdin }).on('line', action => {
    win.webContents.executeJavaScript('window.quick(' + JSON.stringify(action) + ')')
  })
})
