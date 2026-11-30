import { useEffect, useRef, useState } from 'preact/hooks';
import { APP_NAME } from '../../shared/brand.ts';
import { AppMark } from '../components/AppMark.tsx';
import { useT } from '../lib/i18n.tsx';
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
  const t = useT();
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
      setState({ phase: 'error', message: t('setup.alreadyRegistered') });
    }
    return () => {
      controller.dispose();
      controllerRef.current = null;
    };
  }, [setupRequired, t]);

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
      <p class="auth-subtitle">{t('setup.subtitle')}</p>

      {state.phase === 'loading' && (
        <div class="setup-panel">
          <output class="boot-spinner" aria-label={t('setup.generatingCode')} />
        </div>
      )}

      {state.phase === 'waiting' && (
        <div class="setup-panel">
          <span class="setup-code__label">{t('setup.shareCode')}</span>
          <output class="setup-code" aria-label={t('setup.approvalCode')}>
            {state.code}
          </output>
          <p class="setup-status">{t('setup.waiting')}</p>
        </div>
      )}

      {state.phase === 'approved' && (
        <div class="setup-panel">
          <p class="msg-ok setup-approved-msg" role="status">
            {t('setup.approved')}
          </p>
          <button type="button" class="btn btn--primary btn--full" disabled={state.busy} onClick={handleConfirmPasskey}>
            {state.busy ? t('setup.creating') : t('setup.createPasskey')}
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
            {t('setup.expired')}
          </p>
          <button type="button" class="btn btn--primary btn--full" onClick={handleNewCode}>
            {t('setup.newCode')}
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
              {t('setup.newCode')}
            </button>
          )}
        </div>
      )}

      {!setupRequired && (
        <button type="button" class="btn btn--ghost" onClick={() => navigate(ROUTES.login, true)}>
          {t('setup.backToSignIn')}
        </button>
      )}
    </div>
  );
}
