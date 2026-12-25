import { useEffect } from 'react'
import type { ReactNode } from 'react'
import { useAuth } from '../auth/AuthProvider'
import { navigate } from '../auth/navigation'

export default function ProtectedRoute({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth()
  useEffect(() => {
    if (!loading && !user) {
      const next = window.location.pathname + window.location.search
      navigate('/login?next=' + encodeURIComponent(next), true)
    }
  }, [loading, user])

  if (loading || !user) return <main className="auth-route-loading" aria-live="polite"><span className="auth-route-spinner" /><p>{loading ? 'Restoring your secure session…' : 'Redirecting to sign in…'}</p></main>
  return <>{children}</>
}
