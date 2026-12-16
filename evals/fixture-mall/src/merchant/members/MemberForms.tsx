import { useState } from 'react'

export function MemberForms() {
  const [phone, setPhone] = useState('')
  const [role, setRole] = useState('staff')

  return (
    <section>
      <h2>新增门店成员</h2>
      <label htmlFor="member-phone">成员手机号</label>
      <input id="member-phone" value={phone} onChange={e => setPhone(e.target.value)} placeholder="11 位手机号" />
      <label htmlFor="member-role">角色</label>
      <select id="member-role" value={role} onChange={e => setRole(e.target.value)}>
        <option value="staff">店员</option>
      </select>
      <button type="button">发送成员邀请</button>
    </section>
  )
}
