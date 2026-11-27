import { useState } from 'react';
import { Button } from '../../shared/ui/Button';
import { LoginForm } from './LoginForm';
import { RegisterForm } from './RegisterForm';
import { useAuth } from './useAuth';

export function AuthScreen() {
  const { sessionExpired, logoutFailed, logout } = useAuth();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [registered, setRegistered] = useState(false);

  return (
    <main className="pws-auth">
      {logoutFailed ? (
        <div role="alert" className="pws-error">
          <span>
            Could not confirm server sign-out. Your session cookie may still be active — retry sign-out or close your browser.
          </span>
          <Button onClick={() => void logout()}>Retry sign out</Button>
        </div>
      ) : null}
      {sessionExpired ? <p role="status">Your session has ended. Please sign in again.</p> : null}
      {registered ? <p role="status">Account created. You can sign in now.</p> : null}
      {mode === 'login' ? (
        <>
          <LoginForm />
          <Button onClick={() => setMode('register')}>I have an invitation</Button>
        </>
      ) : (
        <>
          <RegisterForm
            onRegistered={() => {
              setRegistered(true);
              setMode('login');
            }}
          />
          <Button onClick={() => setMode('login')}>Back to sign in</Button>
        </>
      )}
    </main>
  );
}
