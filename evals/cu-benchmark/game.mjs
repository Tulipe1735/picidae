// Deterministic practice board using the upstream 2048 Grid, Tile and GameManager.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import vm from 'node:vm'

const [id, variant] = process.argv.slice(2)
const fault = variant === 'mutant' ? id : ''
const engine = vm.createContext({})
for (const name of ['grid', 'tile', 'game_manager']) {
  const path = join(process.env.CU_BENCH_CACHE, 'src/2048/js', name + '.js')
  let src = readFileSync(path, 'utf8')
  if (fault === 'C1') src = src.replace('self.score += merged.value;', 'self.score = merged.value;')
  vm.runInContext(src, engine)
}
const { Grid, Tile, GameManager } = engine
const game = Object.create(GameManager.prototype)
game.size = 4
game.addRandomTile = () => {}
game.actuate = () => {}
let moves, zoom, modal, undo, status
function reset() {
  const score = game.score
  game.grid = new Grid(4)
  for (const [x, y, v] of [
    [0, 0, 2],
    [1, 0, 2],
    [0, 1, 4],
  ])
    game.grid.insertTile(new Tile({ x, y }, v))
  game.score = fault === 'C3' && score ? score : 0
  game.over = game.won = false
  moves = 0
  zoom = modal = false
  undo = null
  status = 'Reset | Score ' + game.score
}
function render() {
  const board = game.grid.cells.map(col => col.map(tile => tile?.value ?? 0))
  console.log(JSON.stringify({ board, status, zoom, modal }))
}
reset()
status = 'Score 0 | Moves 0'
render()
for await (const action of createInterface({ input: process.stdin })) {
  if (action === 'Reset') modal = true
  if (action === 'Cancel') modal = false
  if (action === 'Confirm' && modal) reset()
  if (action === 'Zoom in') {
    zoom = fault !== 'C4'
    status = 'Zoom ' + (zoom ? 125 : 100) + '% | Score ' + game.score
  }
  if (action === 'Undo' && undo) {
    game.grid = new Grid(4, undo.grid.cells)
    if (fault !== 'C5') game.score = undo.score
    moves--
    undo = null
    status = 'Undone | Score ' + game.score
  }
  const dir = ['Up', 'Right', 'Down', 'Left'].indexOf(action)
  if (dir >= 0) {
    undo = game.serialize()
    if (fault !== 'C2' || action !== 'Right') game.move(dir)
    if (JSON.stringify(undo.grid) !== JSON.stringify(game.grid.serialize())) moves++
    status = zoom ? 'Zoom 125% | Score ' + game.score : 'Score ' + game.score + ' | Moves ' + moves
  }
  render()
}
