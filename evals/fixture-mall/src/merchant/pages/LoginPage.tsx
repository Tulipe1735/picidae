import { useState } from 'react'

export function LoginPage() {
  const [phone, setPhone] = useState('')
  const [password, setPassword] = useState('')

  return (
    <main>
      <h1>商家登录</h1>
      <label htmlFor="merchant-phone">手机号</label>
      <input id="merchant-phone" value={phone} onChange={e => setPhone(e.target.value)} />
      <label htmlFor="merchant-password">密码</label>
      <input id="merchant-password" type="password" value={password} onChange={e => setPassword(e.target.value)} />
      <button type="submit">登录</button>
    </main>
  )
}
