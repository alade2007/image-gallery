import { useEffect, useState } from 'react'
import { AuthProvider } from './auth/AuthProvider'
import { useAuth } from './auth/useAuth'
import ProtectedRoute from './components/ProtectedRoute'
import { LoginPage, AccountPage } from './pages/AuthRoutes'
import Gallery from './Gallery'
import { ThemeProvider } from './theme/ThemeProvider'

function AppRoutes() {
  const [pathname, setPathname] = useState(window.location.pathname)
  const { loading } = useAuth()

  useEffect(() => {
    const updatePath = () => setPathname(window.location.pathname)
    window.addEventListener('popstate', updatePath)
    return () => window.removeEventListener('popstate', updatePath)
  }, [])

  if (pathname === '/login') return <LoginPage />
  if (pathname === '/account' || pathname.startsWith('/account/')) {
    return <ProtectedRoute><AccountPage /></ProtectedRoute>
  }
  if (loading) return <main className="auth-route-loading" aria-live="polite"><span className="auth-route-spinner" /><p>Restoring your gallery session…</p></main>
  return <Gallery />
}

export default function App() {
  return <ThemeProvider><AuthProvider><AppRoutes /></AuthProvider></ThemeProvider>
}
