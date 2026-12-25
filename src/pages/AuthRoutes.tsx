import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import {
  ArrowLeft, BadgeCheck, CalendarDays, Cloud, Eye, EyeOff, Folder,
  Grid2X2, Heart, Image, LoaderCircle, LockKeyhole, LogOut, Mail,
  RefreshCw, Share2, ShieldCheck, UserRound,
} from 'lucide-react'
import { useAuth } from '../auth/useAuth'
import { navigate, safeReturnPath } from '../auth/navigation'
import { supabase } from '../lib/supabase'
import './AuthRoutes.css'
import ThemeToggle from '../theme/ThemeToggle'

type AccountStats = {
  images: number
  collections: number
  favorites: number
  publicShares: number
}

const emptyStats: AccountStats = { images: 0, collections: 0, favorites: 0, publicShares: 0 }

function formatDate(value?: string) {
  if (!value) return 'Not available'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? 'Not available' : new Intl.DateTimeFormat(undefined, { dateStyle: 'long' }).format(date)
}

export function LoginPage() {
  const { user, loading } = useAuth()
  const [mode, setMode] = useState<'signin' | 'signup'>('signin')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [visible, setVisible] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const nextPath = safeReturnPath(new URLSearchParams(window.location.search).get('next'))

  useEffect(() => { if (!loading && user) navigate(nextPath, true) }, [loading, user, nextPath])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!supabase) { setError('Authentication is not configured. Add the Supabase environment variables and try again.'); return }
    setBusy(true); setError(''); setNotice('')
    try {
      if (mode === 'signup') {
        const { data, error: authError } = await supabase.auth.signUp({ email: email.trim(), password })
        if (authError) throw authError
        if (!data.session) {
          setNotice('Your account has been created. Check your email for the confirmation link, then sign in.')
          setMode('signin')
        } else navigate(nextPath, true)
      } else {
        const { error: authError } = await supabase.auth.signInWithPassword({ email: email.trim(), password })
        if (authError) throw authError
        navigate(nextPath, true)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed. Please try again.')
    } finally { setBusy(false) }
  }

  return <main className="auth-route-page"><section className="auth-route-card"><div className="auth-theme-toggle"><ThemeToggle /></div>
    <a className="auth-back-link" href="/" onClick={(event) => { event.preventDefault(); navigate('/') }}><ArrowLeft size={15} /> Back to local gallery</a>
    <div className="auth-route-brand"><span><Grid2X2 size={19} /></span><strong>Luma</strong></div>
    <div className="auth-route-heading"><span className="auth-route-eyebrow">YOUR PRIVATE WORKSPACE</span><h1>{mode === 'signup' ? 'Create your account' : 'Welcome back'}</h1><p>{mode === 'signup' ? 'Create an account to securely sync your images across devices.' : 'Sign in to access your cloud gallery and account settings.'}</p></div>
    {!supabase && <div className="auth-route-alert error">Supabase is not configured. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.</div>}
    {error && <div className="auth-route-alert error" role="alert">{error}</div>}
    {notice && <div className="auth-route-alert success" role="status">{notice}</div>}
    <form className="auth-route-form" onSubmit={submit}>
      <label htmlFor="auth-route-email">Email address</label>
      <div className="auth-route-input"><Mail size={17} /><input id="auth-route-email" type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@example.com" required /></div>
      <label htmlFor="auth-route-password">Password</label>
      <div className="auth-route-input"><LockKeyhole size={17} /><input id="auth-route-password" type={visible ? 'text' : 'password'} autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} minLength={6} value={password} onChange={(event) => setPassword(event.target.value)} placeholder="At least 6 characters" required /><button type="button" className="password-visibility-toggle" aria-label={visible ? 'Hide password' : 'Show password'} onClick={() => setVisible((value) => !value)}>{visible ? <EyeOff size={17} /> : <Eye size={17} />}</button></div>
      <button className="auth-route-submit" type="submit" disabled={busy || !supabase || loading}>{busy ? <LoaderCircle className="auth-route-spin" size={17} /> : null}{busy ? 'Please wait…' : mode === 'signup' ? 'Create account' : 'Sign in'}</button>
    </form>
    <p className="auth-route-switch">{mode === 'signin' ? 'New to Luma?' : 'Already have an account?'} <button type="button" onClick={() => { setMode((value) => value === 'signin' ? 'signup' : 'signin'); setError(''); setNotice('') }}>{mode === 'signin' ? 'Create an account' : 'Sign in'}</button></p>
    <p className="auth-route-guest">You can still use the local gallery without signing in. Cloud sync and account settings require an account.</p>
  </section></main>
}

export function AccountPage() {
  const { user } = useAuth()
  const [stats, setStats] = useState<AccountStats>(emptyStats)
  const [statsLoading, setStatsLoading] = useState(true)
  const [statsError, setStatsError] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [passwordVisible, setPasswordVisible] = useState(false)

  useEffect(() => {
    // ProtectedRoute guarantees an authenticated user before this page mounts.
    if (!supabase || !user) return
    let active = true
    async function loadStats() {
      setStatsLoading(true)
      setStatsError('')
      const [images, collections, favorites, publicShares] = await Promise.all([
        supabase!.from('images').select('id', { count: 'exact', head: true }).eq('user_id', user!.id),
        supabase!.from('collections').select('id', { count: 'exact', head: true }).eq('user_id', user!.id),
        supabase!.from('images').select('id', { count: 'exact', head: true }).eq('user_id', user!.id).eq('favorite', true),
        supabase!.from('images').select('id', { count: 'exact', head: true }).eq('user_id', user!.id).eq('is_public', true),
      ])
      if (!active) return
      const firstError = images.error ?? collections.error ?? favorites.error ?? publicShares.error
      if (firstError) setStatsError('Some cloud statistics could not be loaded. Your account and gallery data are unchanged.')
      setStats({
        images: images.count ?? 0,
        collections: collections.count ?? 0,
        favorites: favorites.count ?? 0,
        publicShares: publicShares.count ?? 0,
      })
      setStatsLoading(false)
    }
    void loadStats()
    return () => { active = false }
  }, [user])

  async function updatePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!supabase) return
    if (newPassword.length < 8) { setError('Use a password with at least 8 characters.'); return }
    if (newPassword !== confirmPassword) { setError('The passwords do not match.'); return }
    setBusy(true); setError(''); setNotice('')
    const { error: updateError } = await supabase.auth.updateUser({ password: newPassword })
    setBusy(false)
    if (updateError) { setError(updateError.message); return }
    setNewPassword(''); setConfirmPassword('')
    setNotice('Your password has been updated.')
  }

  async function signOut() {
    if (!supabase) return
    setBusy(true); setError(''); setNotice('')
    const { error: signOutError } = await supabase.auth.signOut({ scope: 'local' })
    setBusy(false)
    if (signOutError) { setError(signOutError.message); return }
    navigate('/', true)
  }

  const metricCards = [
    { label: 'Cloud images', value: stats.images, icon: Image, hint: 'Images in your private library' },
    { label: 'Collections', value: stats.collections, icon: Folder, hint: 'Organised image collections' },
    { label: 'Favorites', value: stats.favorites, icon: Heart, hint: 'Images marked as favorites' },
    { label: 'Public shares', value: stats.publicShares, icon: Share2, hint: 'Images with active public links' },
  ]

  return <main className="account-route-page">
    <header className="account-route-topbar">
      <button type="button" onClick={() => navigate('/')}><ArrowLeft size={16} /> Back to gallery</button>
      <div className="auth-route-brand"><span><Grid2X2 size={18} /></span><strong>Luma</strong></div>
      <ThemeToggle />
      <button className="account-route-refresh" type="button" onClick={() => window.location.reload()} aria-label="Refresh account dashboard"><RefreshCw size={15} /> Refresh</button>
    </header>

    <div className="account-dashboard">
      <section className="account-dashboard-heading">
        <div><span className="auth-route-eyebrow">YOUR LUMA WORKSPACE</span><h1>Account overview</h1><p>Manage your profile, cloud library and account security.</p></div>
        <div className="account-status-pill"><span /> Cloud account active</div>
      </section>

      <section className="account-metrics" aria-label="Cloud gallery statistics">
        {metricCards.map(({ label, value, icon: Icon, hint }) => <article className="account-metric-card" key={label}>
          <div className="account-metric-top"><span>{label}</span><i><Icon size={17} /></i></div>
          <strong>{statsLoading ? '—' : value.toLocaleString()}</strong>
          <small>{hint}</small>
        </article>)}
      </section>
      {statsError && <p className="account-dashboard-message" role="status">{statsError}</p>}

      <div className="account-dashboard-grid">
        <section className="account-panel">
          <div className="account-panel-heading"><span className="account-panel-icon"><UserRound size={18} /></span><div><h2>Profile information</h2><p>Your signed-in Luma identity.</p></div></div>
          <div className="account-profile-row"><span className="account-profile-avatar">{(user?.email?.[0] ?? 'L').toUpperCase()}</span><div><strong>{user?.email ?? 'Luma user'}</strong><small>Account email</small></div><span className="account-verified">{user?.email_confirmed_at ? <><BadgeCheck size={14} /> Verified</> : 'Unverified'}</span></div>
          <div className="account-info-list">
            <div><span><Mail size={15} /> Email address</span><strong>{user?.email ?? '—'}</strong></div>
            <div><span><CalendarDays size={15} /> Account created</span><strong>{formatDate(user?.created_at)}</strong></div>
            <div><span><ShieldCheck size={15} /> Authentication</span><strong>Supabase secure sign-in</strong></div>
          </div>
        </section>

        <section className="account-panel">
          <div className="account-panel-heading"><span className="account-panel-icon"><Cloud size={18} /></span><div><h2>Cloud library</h2><p>Your account-owned content in Supabase.</p></div></div>
          <div className="account-cloud-summary"><div className="account-cloud-symbol"><Cloud size={22} /></div><div><strong>{statsLoading ? 'Loading cloud data…' : 'Cloud sync connected'}</strong><small>{stats.images.toLocaleString()} images · {stats.collections.toLocaleString()} collections</small></div></div>
          <div className="account-cloud-note"><ShieldCheck size={16} /><p>Your cloud images and collections are protected by your account. Signing out does not delete them.</p></div>
          <button className="account-secondary-action" type="button" onClick={() => navigate('/')}><Grid2X2 size={16} /> Open gallery</button>
        </section>

        <section className="account-panel account-security-panel">
          <div className="account-panel-heading"><span className="account-panel-icon"><LockKeyhole size={18} /></span><div><h2>Security</h2><p>Change the password used to sign in.</p></div></div>
          <form className="account-password-form" onSubmit={(event) => void updatePassword(event)}>
            <label htmlFor="account-new-password">New password</label>
            <div className="auth-route-input"><LockKeyhole size={16} /><input id="account-new-password" type={passwordVisible ? 'text' : 'password'} autoComplete="new-password" minLength={8} value={newPassword} onChange={(event) => setNewPassword(event.target.value)} placeholder="At least 8 characters" required /><button type="button" className="password-visibility-toggle" aria-label={passwordVisible ? 'Hide password' : 'Show password'} onClick={() => setPasswordVisible((value) => !value)}>{passwordVisible ? <EyeOff size={16} /> : <Eye size={16} />}</button></div>
            <label htmlFor="account-confirm-password">Confirm new password</label>
            <div className="auth-route-input"><LockKeyhole size={16} /><input id="account-confirm-password" type={passwordVisible ? 'text' : 'password'} autoComplete="new-password" minLength={8} value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} placeholder="Enter the new password again" required /></div>
            <button className="account-secondary-action account-password-submit" type="submit" disabled={busy || !newPassword || !confirmPassword}>{busy ? <LoaderCircle className="auth-route-spin" size={16} /> : <ShieldCheck size={16} />}{busy ? 'Updating…' : 'Update password'}</button>
          </form>
        </section>

        <section className="account-panel account-danger-panel">
          <div className="account-panel-heading"><span className="account-panel-icon danger"><LogOut size={18} /></span><div><h2>Sign out</h2><p>End the Luma session on this device.</p></div></div>
          <p className="account-signout-description">This only signs you out of this browser. It will not remove your cloud images, collections, favorites or public share settings.</p>
          <button className="account-route-signout" type="button" onClick={() => void signOut()} disabled={busy}><LogOut size={16} /> {busy ? 'Please wait…' : 'Sign out of this device'}</button>
        </section>
      </div>
      {error && <div className="auth-route-alert error account-feedback" role="alert">{error}</div>}
      {notice && <div className="auth-route-alert success account-feedback" role="status">{notice}</div>}
      <p className="account-dashboard-footnote"><ShieldCheck size={13} /> Your local gallery remains available when you sign out.</p>
    </div>
  </main>
}
