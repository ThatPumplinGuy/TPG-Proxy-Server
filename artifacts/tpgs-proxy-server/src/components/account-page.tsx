import { ArrowLeft } from 'lucide-react';
import { SignIn, SignUp } from '@clerk/react';

type Props = { mode: 'sign-in' | 'sign-up'; onNavigate: (path: string) => void; authEnabled: boolean };

export function AccountPage({ mode, onNavigate, authEnabled }: Props) {
  const signup = mode === 'sign-up';
  const basePath = import.meta.env.BASE_URL.replace(/\/$/, '');

  return (
    <main className="auth-page">
      <section className="auth-aside">
        <div className="auth-brand"><span className="auth-brand-mark"><img src={`${basePath}/logo.png`} alt="" /></span>TPG&apos;s Proxy Server</div>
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
          <div className="clerk-auth-mount">
            {!authEnabled ? (
              <div className="auth-disabled" role="status">
                <strong>Account sign-in is offline in this Pages build.</strong>
                <p>Browser settings and bookmarks still work on this device. Account sync and social features need the Replit service.</p>
              </div>
            ) : signup ? (
              <SignUp
                routing="path"
                path={`${basePath}/sign-up`}
                signInUrl={`${basePath}/sign-in`}
              />
            ) : (
              <SignIn
                routing="path"
                path={`${basePath}/sign-in`}
                signUpUrl={`${basePath}/sign-up`}
              />
            )}
          </div>
        </div>
      </section>
    </main>
  );
}
