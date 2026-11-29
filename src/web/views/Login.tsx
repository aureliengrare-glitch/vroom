import { useState } from 'preact/hooks';
import { APP_NAME } from '../../shared/brand.ts';
import { formatAuthError, loginWithPasskey } from '../auth.ts';
import { AppMark } from '../components/AppMark.tsx';

export function LoginView({ appName = APP_NAME, onSuccess }: { appName?: string; onSuccess: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleLogin = async () => {
    setBusy(true);
    setError(null);
    try {
      await loginWithPasskey();
      onSuccess();
    } catch (err) {
      setError(formatAuthError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div class="view view--center auth-screen">
      <div class="auth-mark" aria-hidden="true">
        <AppMark size={48} />
      </div>
      <h1 class="auth-title">{appName}</h1>
      <p class="auth-subtitle">Private access to your dashboard</p>

      <button type="button" class="btn btn--primary btn--full" disabled={busy} onClick={handleLogin}>
        {busy ? 'Checking…' : 'Sign in with a passkey'}
      </button>

      {error && (
        <p class="auth-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
