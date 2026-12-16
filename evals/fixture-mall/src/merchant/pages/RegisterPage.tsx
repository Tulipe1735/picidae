import { useState } from 'react'

export function RegisterPage() {
  const [phone, setPhone] = useState('')
  const [agreed, setAgreed] = useState(false)
  const [notice, setNotice] = useState('')

  function sendCode() {
    if (!/^1\d{10}$/.test(phone)) {
      setNotice('请填写 11 位大陆手机号。')
      return
    }
    fetch('/api/merchant/sms', { method: 'POST' })
  }

  return (
    <main>
      <h1>商家注册</h1>
      <label htmlFor="reg-phone">手机号</label>
      <input id="reg-phone" value={phone} onChange={e => setPhone(e.target.value)} placeholder="请输入手机号" />
      <button type="button" onClick={sendCode}>
        获取验证码
      </button>
      <label>
        <input id="reg-agree" type="checkbox" checked={agreed} onChange={e => setAgreed(e.target.checked)} />
        同意服务协议
      </label>
      {notice && <p role="alert">{notice}</p>}
    </main>
  )
}
