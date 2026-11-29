import { render } from 'preact';
import { App } from './app.tsx';
// Library CSS first so app.css wins at equal specificity (e.g. .map-canvas position).
import 'maplibre-gl/dist/maplibre-gl.css';
import './styles/app.css';

const root = document.getElementById('app');
if (root) render(<App />, root);

// Service worker only in production builds: in dev it would cache Vite modules.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {
      /* non-fatal: app works without offline shell */
    });
  });
}
