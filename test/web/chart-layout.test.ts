import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('../../src/web/styles/app.css', import.meta.url), 'utf8');

describe('chart touch ergonomics CSS contract', () => {
  it('sets touch-action: pan-y and disables iOS callout/selection on interactive chart surfaces', () => {
    const rule = /\.chart-interactive\s*\{[^}]*\}/.exec(css)?.[0] ?? '';
    expect(rule).toContain('touch-action: pan-y');
    expect(rule).toContain('user-select: none');
    expect(rule).toContain('-webkit-touch-callout: none');
  });

  it('keeps tooltips non-interactive so they never intercept touch scrubbing', () => {
    const rule = /\.chart-tooltip\s*\{[^}]*\}/.exec(css)?.[0] ?? '';
    expect(rule).toContain('pointer-events: none');
  });
});
