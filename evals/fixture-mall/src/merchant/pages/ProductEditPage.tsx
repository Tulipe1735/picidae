import { useState } from 'react'

export function ProductEditPage() {
  const [name, setName] = useState('')
  const [price, setPrice] = useState('')
  const [stock, setStock] = useState('')
  const [msg, setMsg] = useState('')

  function save(e) {
    e.preventDefault()
    if (Number(price) < 0) {
      setMsg('商品价格不能为负数。')
      return
    }
    fetch('/api/merchant/products', { method: 'POST' })
    setMsg('商品已保存')
  }

  return (
    <form onSubmit={save}>
      <h1>商家商品编辑</h1>
      <label htmlFor="prod-name">商品名称</label>
      <input id="prod-name" value={name} onChange={e => setName(e.target.value)} />
      <label htmlFor="prod-price">商品价格</label>
      <input id="prod-price" value={price} onChange={e => setPrice(e.target.value)} />
      <label htmlFor="prod-stock">库存数量</label>
      <input id="prod-stock" value={stock} onChange={e => setStock(e.target.value)} />
      <Button type="submit">保存商品</Button>
      {msg && <p>{msg}</p>}
    </form>
  )
}
