const { contextBridge, ipcRenderer } = require('electron')

// 页面只能读取文档名。监听器在隔离上下文里采集证据，不向网页暴露 IPC。
contextBridge.exposeInMainWorld('picidae', { title: new URL(location.href).searchParams.get('title') })
window.addEventListener('DOMContentLoaded', () => {
  const field = document.querySelector('input')
  const result = document.querySelector('#result')
  const observe = event => {
    ipcRenderer.send('picidae:observed', {
      source: event?.type ?? 'snapshot',
      text: field.value,
      status: result.textContent,
      firstResponder: document.activeElement === field,
      trusted: event?.isTrusted,
    })
  }
  field.addEventListener('input', observe)
  field.addEventListener('change', observe)
  // 冒泡到 document 时业务代码已经更新预览文本。
  document.addEventListener('click', event => {
    if (event.target === document.querySelector('button')) observe(event)
  })
  ipcRenderer.on('picidae:snapshot', () => observe())
})
