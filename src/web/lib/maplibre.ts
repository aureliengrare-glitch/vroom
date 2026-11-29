import * as maplibregl from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';

/**
 * Left to itself, MapLibre derives its worker URL from `import.meta.url` of the bundle (a file
 * Vite does not emit) or falls back to a blob: URL, which `worker-src 'self'` forbids. Point it
 * at the published worker script instead: `?url` makes Vite emit it as a same-origin hashed asset
 * (assetsInlineLimit is 0, so never a data: URL) and MapLibre starts it as a module worker.
 */
maplibregl.setWorkerUrl(workerUrl);

export default maplibregl;

/**
 * Detached element for a `Marker`: the pin is drawn by app.css (no icon image to serve, no
 * `style="..."` attribute, which `style-src 'self'` forbids); children are appended in order so
 * later ones paint on top.
 */
export function markerElement(className: string, ...children: string[]): HTMLElement {
  const root = document.createElement('div');
  root.className = className;
  for (const child of children) {
    const el = document.createElement('div');
    el.className = child;
    root.appendChild(el);
  }
  return root;
}
