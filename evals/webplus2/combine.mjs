import {readFileSync,writeFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {exactMcNemar} from '../compare-deconfounded.mjs'

// Published original-nine counts from the paper's visible-holdout table (P0/P3 cohorts),
// plus the two frozen three-project extension blocks. These blocks retain separate
// provenance; this pooled view is explicitly secondary/exploratory.
const original={
  P0:{global:{strict:5,intact:0,joint:0},directed:{strict:6,intact:8,joint:5}},
  P3:{global:{strict:4,intact:0,joint:0},directed:{strict:4,intact:7,joint:4}},
}
const load=file=>JSON.parse(readFileSync('results/'+file+'.json'))
export function combine(){
  const first=load('webplus/summary')
  const second=load('webplus2/summary')
  const out={}
  for(const arm of ['P0','P3']){
    const blocks=[original[arm],first[arm].totals,second[arm].totals]
    const totals={}
    for(const route of ['global','directed']){
      totals[route]=Object.fromEntries(['strict','intact','joint'].map(key=>[
        key,blocks.reduce((n,b)=>n+(b[route]?.[key]??0),0),
      ]))
    }
    // Global joint is zero in every block, so each directed joint success is a
    // discordant pair (b = total directed joint, c = 0).
    const b=totals.directed.joint
    totals.paired={
      directed_vs_global:exactMcNemar(
        Array.from({length:15},(_,i)=>i<b),
        Array.from({length:15},()=>false),
        x=>x,
      ),
    }
    const locator={n:6,totals:Object.fromEntries(['strict','intact','joint'].map(key=>[
      key,first[arm].totals.locator[key]+second[arm].totals.locator[key],
    ]))}
    out[arm]={n:15,totals,locatorExtensionsOnly:locator,blocks:{original:original[arm],firstExtension:first[arm].totals,secondExtension:second[arm].totals}}
  }
  return out
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const result=combine()
  writeFileSync('results/webplus-combined.json',JSON.stringify(result,null,2)+'\n')
  console.log(JSON.stringify(result,null,2))
}
