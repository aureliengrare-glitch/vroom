import { useEffect, useRef, useState } from 'preact/hooks';
import { APP_NAME } from '../../shared/brand.ts';
import { AppMark } from '../components/AppMark.tsx';
import { createBrowserSetupFlow, type SetupFlowController, type SetupFlowState } from '../lib/setup-flow.ts';
import { navigate, ROUTES } from '../router.ts';

export function SetupView({
  appName = APP_NAME,
  setupRequired,
  onSuccess,
}: {
  appName?: string;
  setupRequired: boolean;
  onSuccess: () => void;
}) {
  const [state, setState] = useState<SetupFlowState>({ phase: 'loading' });
  const controllerRef = useRef<SetupFlowController | null>(null);
  const onSuccessRef = useRef(onSuccess);
  onSuccessRef.current = onSuccess;

  useEffect(() => {
    const controller = createBrowserSetupFlow(setState, () => onSuccessRef.current());
    controllerRef.current = controller;
    if (setupRequired) {
      void controller.start();
    } else {
      setState({ phase: 'error', message: 'A passkey is already registered.' });
    }
    return () => {
      controller.dispose();
      controllerRef.current = null;
    };
  }, [setupRequired]);

  const handleNewCode = () => {
    void controllerRef.current?.start();
  };

  const handleConfirmPasskey = () => {
    void controllerRef.current?.confirmPasskey();
  };

  return (
    <div class="view view--center auth-screen">
      <div class="auth-mark" aria-hidden="true">
        <AppMark size={48} />
      </div>
      <h1 class="auth-title">{appName}</h1>
      <p class="auth-subtitle">
        First sign-in. A short code is shown below. Give it to the operator, who approves it on the server. Then confirm
        with Face ID or your device passkey prompt.
      </p>

      {state.phase === 'loading' && (
        <div class="setup-panel">
          <output class="boot-spinner" aria-label="Generating code" />
        </div>
      )}

      {state.phase === 'waiting' && (
        <div class="setup-panel">
          <span class="setup-code__label">Share this code with the operator</span>
          <output class="setup-code" aria-label="Approval code">
            {state.code}
          </output>
          <p class="setup-status">Waiting for approval…</p>
        </div>
      )}

      {state.phase === 'approved' && (
        <div class="setup-panel">
          <p class="msg-ok setup-approved-msg" role="status">
            Code approved — create your passkey
          </p>
          <button type="button" class="btn btn--primary btn--full" disabled={state.busy} onClick={handleConfirmPasskey}>
            {state.busy ? 'Creating passkey…' : 'Create my passkey'}
          </button>
          {state.error && (
            <p class="auth-error" role="alert">
              {state.error}
            </p>
          )}
        </div>
      )}

      {state.phase === 'expired' && (
        <div class="setup-panel">
          <p class="auth-error" role="alert">
            This code has expired.
          </p>
          <button type="button" class="btn btn--primary btn--full" onClick={handleNewCode}>
            New code
          </button>
        </div>
      )}

      {state.phase === 'error' && (
        <div class="setup-panel">
          <p class="auth-error" role="alert">
            {state.message}
          </p>
          {setupRequired && (
            <button type="button" class="btn btn--primary btn--full" onClick={handleNewCode}>
              New code
            </button>
          )}
        </div>
      )}

      {!setupRequired && (
        <button type="button" class="btn btn--ghost" onClick={() => navigate(ROUTES.login, true)}>
          Back to sign-in
        </button>
      )}
    </div>
  );
}
