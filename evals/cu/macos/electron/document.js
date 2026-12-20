document.title = window.picidae.title
const field = document.querySelector('input')
const result = document.querySelector('#result')
document.querySelector('button').addEventListener('click', () => {
  result.textContent = 'Ready ' + field.value
})

if (window.picidae.catalog) {
  document.body.insertAdjacentHTML(
    'beforeend',
    `
    <style>section { margin-top: 18px } section input {width:auto; display:inline; margin:0}
      section button {padding: 4px 10px; margin-right: 5px} ul {margin: 4px 0}</style>
    <section>
      <textarea aria-label="Notes" id="notes"></textarea>
      <label><input type="checkbox" id="agree">Agree</label>
      <button role="switch" aria-checked="false" id="sync">Sync</button>
      <div id="tools" role="menu" aria-label="Tools"><button role="menuitem" id="export">Export</button></div>
      <ul id="entries" role="listbox" aria-label="Entries"></ul>
      <div id="dynamic"></div>
      <button id="disabled" disabled>Disabled</button>
      <input aria-label="Locked" id="locked" readonly value="fixed">
      <button id="unnamed"><span aria-hidden="true">▲</span></button>
      <canvas width="90" height="30" aria-hidden="true"></canvas>
    </section>`,
  )
  const buttons = document.querySelector('#dynamic')
  const entries = document.querySelector('#entries')
  const commands = []
  function rebuild(rebuilt) {
    const ids = rebuilt ? ['right', 'left'] : ['left', 'right']
    const rows = rebuilt ? ['Beta', 'Alpha'] : ['Alpha', 'Beta']
    buttons.innerHTML =
      ids.map(id => '<button id="' + id + '">Twin</button>').join('') + '<button id="replace">Replace</button>'
    entries.innerHTML = rows
      .map(
        row =>
          '<li role="option" aria-selected="' + (row === 'Alpha') + '" id="' + row.toLowerCase() + '">' + row + '</li>',
      )
      .join('')
    document.body.dataset.rebuilt = rebuilt ? 'yes' : 'no'
  }
  rebuild(false)
  window.addEventListener('catalog-rebuild', () => rebuild(true))
  const ctx = document.querySelector('canvas').getContext('2d')
  ctx.fillStyle = '#8651bc'
  ctx.fillRect(0, 0, 90, 30)
  document.querySelector('section').addEventListener('click', e => {
    if (e.target.id === 'sync') {
      e.target.setAttribute('aria-checked', String(e.target.getAttribute('aria-checked') !== 'true'))
    } else if (e.target.closest('button')) {
      commands.push(e.target.closest('button').id)
      document.body.dataset.commands = JSON.stringify(commands)
    }
  })
}
