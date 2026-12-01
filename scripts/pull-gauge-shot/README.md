# PullGauge Screenshot Harness (dev-only)

Standalone dev harness for capturing fixed-state screenshots of `PullGauge` without shipping any test hooks in the production bundle (`vite build` only bundles `src/web/index.html` and `src/sw/sw.ts`).

## Run locally

```bash
npx vite scripts/pull-gauge-shot --port 5179 --host 127.0.0.1
```

Then open (or point Playwright at):

- `http://127.0.0.1:5179/` for all 4 specimens (`pulling 50%`, `ready 100%`, `loading`, `reduced-motion loading`)
- `http://127.0.0.1:5179/?state=pulling&progress=0.5` for mid-pull only
- `http://127.0.0.1:5179/?state=ready&progress=1` for ready state only
- `http://127.0.0.1:5179/?state=loading&progress=1` for loading state only
