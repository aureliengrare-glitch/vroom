import { render } from 'preact';
import '../../src/web/styles/app.css';
import { PullGauge } from '../../src/web/components/PullGauge.tsx';
import type { PullState } from '../../src/web/lib/pull-to-refresh.ts';

interface ShotSpecimen {
  id: string;
  label: string;
  progress: number;
  state: PullState;
  reducedMotion?: boolean;
}

const SPECIMENS: ShotSpecimen[] = [
  { id: 'pulling', label: 'Pulling (50%)', progress: 0.5, state: 'pulling' },
  { id: 'ready', label: 'Ready (100%)', progress: 1, state: 'ready' },
  { id: 'loading', label: 'Loading (sweeping)', progress: 1, state: 'loading' },
  { id: 'reduced', label: 'Loading (reduced motion)', progress: 1, state: 'loading', reducedMotion: true },
];

function parseQuerySpecimen(): ShotSpecimen | null {
  const params = new URLSearchParams(window.location.search);
  const state = params.get('state') as PullState | null;
  if (!state || !['idle', 'pulling', 'ready', 'loading', 'retracting'].includes(state)) return null;
  const rawProgress = Number(params.get('progress') ?? '0.5');
  const progress = Number.isFinite(rawProgress) ? Math.max(0, Math.min(1, rawProgress)) : 0.5;
  const reducedMotion = params.get('reduced') === '1';
  return { id: 'single', label: `${state} (${Math.round(progress * 100)}%)`, progress, state, reducedMotion };
}

function HarnessApp() {
  const single = parseQuerySpecimen();
  const items = single ? [single] : SPECIMENS;

  return (
    <main
      style={{
        minHeight: '100vh',
        background: 'var(--bg)',
        color: 'var(--text)',
        padding: '24px 16px',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: '16px',
      }}
    >
      {items.map((item) => (
        <section
          key={item.id}
          data-specimen={item.id}
          class="card"
          style={{
            width: '320px',
            padding: '16px',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: '10px',
          }}
        >
          <PullGauge progress={item.progress} state={item.state} reducedMotion={Boolean(item.reducedMotion)} />
          <div style={{ fontSize: '0.82rem', color: 'var(--muted)' }}>{item.label}</div>
        </section>
      ))}
    </main>
  );
}

const root = document.getElementById('shot-root');
if (root) {
  render(<HarnessApp />, root);
}
