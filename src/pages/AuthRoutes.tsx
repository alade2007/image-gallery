import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { ArrowLeft, Eye, EyeOff, Grid2X2, LoaderCircle, LockKeyhole, LogOut, Mail, ShieldCheck, UserRound } from 'lucide-react'
import { useAuth } from '../auth/AuthProvider'
import { navigate, safeReturnPath } from '../auth/navigation'
import { supabase } from '../lib/supabase'
import './AuthRoutes.css'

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

  return <main className="auth-route-page"><section className="auth-route-card">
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
      <div className="auth-route-input"><LockKeyhole size={17} /><input id="auth-route-password" type={visible ? 'text' : 'password'} autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} minLength={6} value={password} onChange={(event) => setPassword(event.target.value)} placeholder="At least 6 characters" required /><button type="button" aria-label={visible ? 'Hide password' : 'Show password'} onClick={() => setVisible((value) => !value)}>{visible ? <EyeOff size={17} /> : <Eye size={17} />}</button></div>
      <button className="auth-route-submit" type="submit" disabled={busy || !supabase || loading}>{busy ? <LoaderCircle className="auth-route-spin" size={17} /> : null}{busy ? 'Please wait…' : mode === 'signup' ? 'Create account' : 'Sign in'}</button>
    </form>
    <p className="auth-route-switch">{mode === 'signin' ? 'New to Luma?' : 'Already have an account?'} <button type="button" onClick={() => { setMode((value) => value === 'signin' ? 'signup' : 'signin'); setError(''); setNotice('') }}>{mode === 'signin' ? 'Create an account' : 'Sign in'}</button></p>
    <p className="auth-route-guest">You can still use the local gallery without signing in. Cloud sync and account settings require an account.</p>
  </section></main>
}

export function AccountPage() {
  const { user } = useAuth()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function signOut() {
    if (!supabase) return
    setBusy(true); setError('')
    const { error: signOutError } = await supabase.auth.signOut({ scope: 'local' })
    setBusy(false)
    if (signOutError) { setError(signOutError.message); return }
    navigate('/', true)
  }

  return <main className="account-route-page"><header className="account-route-topbar">
    <button type="button" onClick={() => navigate('/')}><ArrowLeft size={16} /> Gallery</button>
    <div className="auth-route-brand"><span><Grid2X2 size={18} /></span><strong>Luma</strong></div>
  </header><section className="account-route-card">
    <div className="account-route-icon"><UserRound size={23} /></div><span className="auth-route-eyebrow">ACCOUNT SETTINGS</span><h1>Your account</h1>
    <p className="account-route-intro">Manage the identity connected to your private cloud gallery.</p>
    <div className="account-route-detail"><span><Mail size={18} /></span><div><small>EMAIL ADDRESS</small><strong>{user?.email ?? 'Signed-in user'}</strong></div></div>
    <div className="account-route-detail"><span><ShieldCheck size={18} /></span><div><small>ACCOUNT SECURITY</small><strong>Protected by Supabase Authentication</strong></div></div>
    {error && <div className="auth-route-alert error" role="alert">{error}</div>}
    <button className="account-route-signout" type="button" onClick={() => void signOut()} disabled={busy}><LogOut size={17} /> {busy ? 'Signing out…' : 'Sign out of this device'}</button>
    <p className="account-route-note">Signing out does not delete your cloud images, collections, or share settings.</p>
  </section></main>
}
