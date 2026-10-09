import { useState } from 'react';
import type { FormEvent } from 'react';
import { ArrowLeft, Globe2 } from 'lucide-react';
import { authClient } from '@/lib/auth-client';

type Props = { mode: 'sign-in' | 'sign-up'; onNavigate: (path: string) => void };

export function AccountPage({ mode, onNavigate }: Props) {
  const signup = mode === 'sign-up';
  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    if (signup && (name.trim().length < 2 || username.trim().length < 3)) {
      setError('Add a display name and a username of at least 3 characters.');
      return;
    }
    if (password.length < 8) {
      setError('Your password must be at least 8 characters.');
      return;
    }
    setBusy(true);
    try {
      const response = signup
        ? await authClient.signUp.email({ email: email.trim(), name: name.trim(), password, username: username.trim() })
        : await authClient.signIn.email({ email: email.trim(), password });
      if (response?.error) throw new Error(response.error.message || 'Authentication failed. Check your details and try again.');
      onNavigate('/');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'We could not complete that request. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="auth-page">
      <section className="auth-aside">
        <div className="auth-brand"><span className="auth-brand-mark"><Globe2 size={18} /></span>TPG&apos;s Proxy Server</div>
        <div className="auth-aside-copy">
          <span className="eyebrow">BROWSER / PEOPLE</span>
          <h1>Your web, with your people close by.</h1>
          <p>A focused proxy browser with a private social layer. Keep browsing public; bring an account when you want to connect.</p>
        </div>
        <div className="auth-aside-foot">PRIVATE MESSAGES · FRIENDS · ONE WORKSPACE</div>
      </section>
      <section className="auth-main">
        <div className="auth-card">
          <button className="auth-back" type="button" onClick={() => onNavigate('/')}><ArrowLeft size={14} /> Back to the browser</button>
          <h2>{signup ? 'Create your account' : 'Welcome back'}</h2>
          <p className="auth-intro">{signup ? 'Set up a profile to find friends and start private conversations.' : 'Sign in to pick up where you left off with your friends.'}</p>
          <form onSubmit={(event) => void submit(event)} noValidate>
            {signup && <>
              <div className="auth-field"><label htmlFor="account-name">Display name</label><input id="account-name" value={name} onChange={(event) => setName(event.target.value)} autoComplete="name" placeholder="How friends will see you" required /></div>
              <div className="auth-field"><label htmlFor="account-username">Username</label><input id="account-username" value={username} onChange={(event) => setUsername(event.target.value.replace(/\s/g, '').toLowerCase())} autoComplete="username" placeholder="yourname" minLength={3} maxLength={30} required /></div>
            </>}
            <div className="auth-field"><label htmlFor="account-email">Email address</label><input id="account-email" type="email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="email" placeholder="you@example.com" required /></div>
            <div className="auth-field"><label htmlFor="account-password">Password</label><input id="account-password" type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete={signup ? 'new-password' : 'current-password'} placeholder="At least 8 characters" minLength={8} required /></div>
            {error && <div className="auth-error" role="alert">{error}</div>}
            <button className="auth-submit" type="submit" disabled={busy}>{busy ? 'Please wait…' : signup ? 'Create account' : 'Sign in'}</button>
          </form>
          <p className="auth-switch">{signup ? 'Already have an account?' : 'New to TPG’s Proxy Server?'} <button type="button" onClick={() => onNavigate(signup ? '/sign-in' : '/sign-up')}>{signup ? 'Sign in' : 'Create an account'}</button></p>
        </div>
      </section>
    </main>
  );
}
