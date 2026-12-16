import { useState } from 'react'

export function LoginPage() {
  const [showBanner, setShowBanner] = useState(true)
  const [account, setAccount] = useState('')
  const [password, setPassword] = useState('')

  function submit() {
    fetch('/api/platform/login', { method: 'POST' })
  }

  return (
    <main>
      <h1>平台管理台登录</h1>
      {showBanner && (
        <div>
          <span>系统维护通知</span>
          <button type="button" onClick={() => setShowBanner(false)}>收起公告</button>
        </div>
      )}
      <label htmlFor="ops-account">账号</label>
      <input id="ops-account" value={account} onChange={e => setAccount(e.target.value)} />
      <label htmlFor="ops-password">密码</label>
      <input id="ops-password" type="password" value={password} onChange={e => setPassword(e.target.value)} />
      <button type="button" onClick={submit}>登录</button>
      <Link to="/platform/activate">
        激活员工账号
      </Link>
    </main>
  )
}
