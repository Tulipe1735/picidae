// Compile experimental variants in an ignored copy. Never modify the shipping backend.
import {cpSync,mkdirSync,readFileSync,writeFileSync,copyFileSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {resolve} from 'node:path'
import {sha} from '../../src/source.ts'
const src='crates/picidae-native', base='runs/p3/native'
mkdirSync(base,{recursive:true})
for(const f of ['Cargo.toml','Cargo.lock','src'])cpSync(src+'/'+f,base+'/'+f,{recursive:true})
const hashes={}
for(const arm of ['Full','noGuard','noStale','noTargeting']){
 for(const file of ['worker.rs','win32/mod.rs']){
  const orig=readFileSync(src+'/src/'+file,'utf8')
  let code=orig
  if(arm==='noGuard'&&file==='win32/mod.rs')code=code.replace('watch(hwnd)?;', '// Ablate only the asynchronous event listener.')
  if(arm==='noStale'&&file==='worker.rs'){
    code=code.replaceAll('if frame.revision != p.frame.revision','if false && frame.revision != p.frame.revision')
      .replace('if changed {','if false && changed {')
      .replace('|| self.gate.roi_changed','|| false && self.gate.roi_changed')
    if((code.match(/false &&/g)||[]).length!==4)throw Error('Unexpected stale gates')
  }
  // Screen-space hit testing is confined to our two overlapping test surfaces.
  // Identical geometry, same process, no OS-wide SendInput.
  if(arm==='noTargeting'&&file==='win32/mod.rs')code=code.replace('pixel::send(self.hwnd, point, op, value)',`
        let top = HWND(std::env::var("P3_SURFACE")?.parse::<usize>()? as *mut _);
        ensure!(owner(top)? == self.pid && rect(top)? == rect(self.hwnd)?, "Not a test surface");
        pixel::send(top, point, op, value)`)
  if(arm!=='Full'&&((arm==='noStale')===(file==='worker.rs'))&&code===orig)throw Error('Patch missed')
  writeFileSync(base+'/src/'+file,code)
 }
 execFileSync('cargo',['build','--release','--locked','--manifest-path',base+'/Cargo.toml','--target-dir',resolve(base,'target')],{stdio:'inherit'})
 copyFileSync(base+'/target/release/picidae-native.exe',base+'/'+arm+'.exe')
 hashes[arm]=sha(readFileSync(base+'/'+arm+'.exe'))
}
// The shipping crate is built independently.
execFileSync('cargo',['build','--release','--locked','--manifest-path',src+'/Cargo.toml'],{stdio:'inherit'})
writeFileSync(base+'/hashes.json',JSON.stringify(hashes))
