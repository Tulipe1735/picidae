import {readFileSync, writeFileSync} from 'node:fs'
import {generate} from '../../src/agent.ts'
import {modelClient} from '../../src/model.ts'
import {repository} from '../../src/source.ts'
import {parseIntentCatalog} from '../../src/intents.ts'

const [repo, file, id, output] = process.argv.slice(2)
const entry = parseIntentCatalog(readFileSync(file,'utf8')).find(item=>item.id===id)
if (!entry) throw Error('Unknown intent ID: '+id)
const model=modelClient({provider:process.env.PROVIDER || 'ollama', model:process.env.MODEL || 'qwen3.5:4b', endpoint:process.env.ENDPOINT})
const plan=await generate({
  repo:repository(repo), intent:entry.intent,
  record:(event,data)=>console.log(event,JSON.stringify(data)),
  call:(system,data,schema)=>{
    if (schema.properties?.network) system+='\n例如，页面出现 "操作完成" 时使用 {"kind":"appears","target":"","expected":"操作完成"}。将引号去掉，target 必须是空字符串。'
    return model(system,data,schema)
  }
})
writeFileSync(output,JSON.stringify({...plan,intentId:id,intentHash:entry.hash},null,2))
