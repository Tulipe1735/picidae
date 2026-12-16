import { LoginPage } from './pages/LoginPage'
import { ActivatePage } from './pages/ActivatePage'

export const platformRoutes = [
  { path: '/platform/login', element: <LoginPage /> },
  { path: '/platform/activate', element: <ActivatePage /> },
  { path: '/platform/dashboard', element: <div>平台工作台</div> },
]
