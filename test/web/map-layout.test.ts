import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * Layout contract of the Map tab (src/web/styles/app.css).
 *
 * Regression: on iPhone Safari the map was blank. `.map-view` / `.map-canvas` were sized with
 * `height: 100%` inside `.content--map`, a flex item with `flex-basis: 0%` whose height children
 * could not resolve against, so both computed to 0px. The map library initialised at size 0 and
 * the absolutely positioned `.map-overlay` was placed above the viewport. The map must instead be
 * sized with `position: absolute; inset: 0` against a containing block with a definite height.
 * This still holds with MapLibre (its own `.maplibregl-map` rule says `position: relative`; the
 * library CSS is imported before app.css so `.map-canvas` wins).
 *
 * This parses the flat CSS of app.css (no nested rules besides @keyframes, no strings with
 * braces or semicolons) instead of adding a browser test dependency.
 */
const css = readFileSync(new URL('../../src/web/styles/app.css', import.meta.url), 'utf8');

type Declarations = Map<string, string>;

function parseBody(body: string): Declarations {
  const decls: Declarations = new Map();
  for (const part of body.split(';')) {
    const colon = part.indexOf(':');
    if (colon === -1) continue;
    decls.set(
      part.slice(0, colon).trim().toLowerCase(),
      part
        .slice(colon + 1)
        .trim()
        .replace(/\s+/g, ' '),
    );
  }
  return decls;
}

/** selector list split into individual selectors -> merged declarations (later rules win). */
function parseRules(cssText: string): Map<string, Declarations> {
  const rules = new Map<string, Declarations>();
  const src = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
  const add = (selector: string, decls: Declarations) => {
    rules.set(selector, new Map([...(rules.get(selector) ?? []), ...decls]));
  };

  let i = 0;
  while (i < src.length) {
    const open = src.indexOf('{', i);
    if (open === -1) break;
    const selector = src.slice(i, open).trim();
    let depth = 1;
    let close = open + 1;
    for (; close < src.length && depth > 0; close++) {
      if (src[close] === '{') depth++;
      else if (src[close] === '}') depth--;
    }
    const body = src.slice(open + 1, close - 1);
    if (selector.startsWith('@')) {
      for (const [nested, decls] of parseRules(body)) add(nested, decls);
    } else {
      const decls = parseBody(body);
      for (const individual of selector.split(',')) add(individual.trim(), decls);
    }
    i = close;
  }
  return rules;
}

const rules = parseRules(css);

function rule(selector: string): Declarations {
  const decls = rules.get(selector);
  expect(decls, `expected a rule for "${selector}" in app.css`).toBeDefined();
  return decls as Declarations;
}

function prop(selector: string, name: string): string | undefined {
  return rule(selector).get(name);
}

/** Resolves `flex-grow`, including the `flex` shorthand (omitted grow defaults to 1 for `auto`, 0 for `none`). */
function flexGrow(decls: Declarations): string | undefined {
  const flex = decls.get('flex');
  if (flex === undefined) return decls.get('flex-grow');
  const grow = flex.split(' ')[0];
  if (grow === 'auto') return '1';
  if (grow === 'none' || grow === 'initial') return '0';
  return grow;
}

/** True when the box is pinned to all four edges of its containing block. */
function fillsParent(decls: Declarations): boolean {
  if (decls.get('inset') === '0') return true;
  return ['top', 'right', 'bottom', 'left'].every((side) => decls.get(side) === '0');
}

describe('app.css: Map tab layout contract', () => {
  it('gives html, body and #app a definite viewport height', () => {
    for (const selector of ['html', 'body', '#app']) {
      expect(prop(selector, 'height'), selector).toMatch(/^(100%|100dvh)$/);
    }
  });

  it('gives .shell a definite viewport height (not only min-height), as a column flex container', () => {
    expect(prop('.shell', 'height')).toBe('100dvh');
    expect(prop('.shell', 'display')).toBe('flex');
    expect(prop('.shell', 'flex-direction')).toBe('column');
  });

  it('makes .content--map a positioned flex item that fills the shell and can shrink', () => {
    const content = rule('.content--map');
    expect(content.get('position')).toBe('relative');
    expect(content.get('min-height')).toBe('0');
    expect(flexGrow(content)).toBe('1');
    // Height comes from flex layout against the definite .shell height, never from an explicit height.
    expect(content.has('height')).toBe(false);
    expect(content.get('max-width')).toBe('none');
    expect(content.get('padding')).toBe('0');
  });

  it.each(['.map-view', '.map-canvas'])('%s fills its parent through position: absolute + inset: 0', (selector) => {
    const decls = rule(selector);
    expect(decls.get('position'), selector).toBe('absolute');
    expect(fillsParent(decls), `${selector} must set inset: 0 (or top/right/bottom/left: 0)`).toBe(true);
    // `height: 100%` inside the flex item does not resolve (flex-basis 0%): computed to 0px, the blank map.
    expect(decls.has('height'), `${selector} must not declare a height`).toBe(false);
  });

  it('keeps the controls and the "Current location" overlay positioned against the full-size .map-view', () => {
    expect(prop('.map-controls', 'position')).toBe('absolute');
    expect(prop('.map-overlay', 'position')).toBe('absolute');
    expect(prop('.map-overlay', 'bottom')).toContain('var(--tabbar-h)');
  });

  it('draws the car marker with CSS only (red dot + halo, no image icon) and keeps no Leaflet rules', () => {
    expect(css.toLowerCase()).not.toContain('leaflet');
    expect(prop('.maplibregl-map', 'background')).toBe('var(--bg)');
    expect(prop('.car-marker__dot', 'background')).toBe('var(--accent)');
    expect(prop('.car-marker__dot', 'border-radius')).toBe('50%');
    expect(prop('.car-marker__halo', 'border-radius')).toBe('50%');
  });

  it('keeps the attribution control clear of the iOS status bar (top-left on the Map tab)', () => {
    expect(prop('.map-canvas .maplibregl-ctrl-top-left', 'top')).toBe('env(safe-area-inset-top)');
  });
});
