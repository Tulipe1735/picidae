import { cpSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const [site, out] = process.argv.slice(2)
const expected = '请填写店员邮箱，或申请开店用的 11 位手机号。'
const assets = join(site, 'assets')
const hits = readdirSync(assets).filter(name => name.endsWith('.js') &&
  readFileSync(join(assets, name), 'utf8').includes(expected))
if (hits.length !== 1) throw Error('Expected one login validation bundle. Check the mall revision.')
const js = readFileSync(join(assets, hits[0]), 'utf8')
if (js.split(expected).length !== 2) throw Error('Ambiguous message')
cpSync(site, out, {recursive: true, force: false, errorOnExist: true})
writeFileSync(join(out, 'assets', hits[0]), js.replace(expected, expected.replace('11 位', '10 位')))
