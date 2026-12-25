import { lazy, Suspense, useEffect, useState } from 'react'
import { AuthProvider } from './auth/AuthProvider'
import { useAuth } from './auth/useAuth'
import ProtectedRoute from './components/ProtectedRoute'
import { ThemeProvider } from './theme/ThemeProvider'

const LoginPage = lazy(() => import('./pages/AuthRoutes').then((module) => ({ default: module.LoginPage })))
const AccountPage = lazy(() => import('./pages/AuthRoutes').then((module) => ({ default: module.AccountPage })))
const Gallery = lazy(() => import('./Gallery'))

function LoadingScreen({ message }: { message: string }) {
  return (
    <main
      aria-live="polite"
      style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: '24px' }}
    >
      <p>{message}</p>
    </main>
  )
}

function AppRoutes() {
  const [pathname, setPathname] = useState(window.location.pathname)
  const { loading } = useAuth()

  useEffect(() => {
    const updatePath = () => setPathname(window.location.pathname)
    window.addEventListener('popstate', updatePath)
    return () => window.removeEventListener('popstate', updatePath)
  }, [])

  if (pathname === '/login') {
    return <Suspense fallback={<LoadingScreen message="Loading sign in…" />}><LoginPage /></Suspense>
  }

  if (pathname === '/account' || pathname.startsWith('/account/')) {
    return (
      <Suspense fallback={<LoadingScreen message="Loading your account…" />}>
        <ProtectedRoute><AccountPage /></ProtectedRoute>
      </Suspense>
    )
  }

  if (loading) return <LoadingScreen message="Restoring your gallery session…" />

  return <Suspense fallback={<LoadingScreen message="Loading your gallery…" />}><Gallery /></Suspense>
}

export default function App() {
  return <ThemeProvider><AuthProvider><AppRoutes /></AuthProvider></ThemeProvider>
}
