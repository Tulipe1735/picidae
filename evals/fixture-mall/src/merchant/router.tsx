import { RegisterPage } from './pages/RegisterPage'
import { LoginPage } from './pages/LoginPage'
import { MemberForms } from './members/MemberForms'

export const merchantRoutes = [
  { path: '/merchant/login', element: <LoginPage /> },
  { path: '/merchant/register', element: <RegisterPage /> },
  { path: '/merchant/members', element: <MemberForms /> },
]
