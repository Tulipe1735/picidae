document.title = window.picidae.title
const field = document.querySelector('input')
const result = document.querySelector('#result')
document.querySelector('button').addEventListener('click', () => {
  result.textContent = 'Ready ' + field.value
})
