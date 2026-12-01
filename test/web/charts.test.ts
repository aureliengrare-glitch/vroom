import { h, render } from 'preact';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_LOCALE, DEFAULT_TIME_ZONE } from '../../src/shared/brand.ts';
import type { ChargerClass } from '../../src/shared/charging.ts';
import { catalogs } from '../../src/shared/i18n/catalogs.ts';
import { LOCALES } from '../../src/shared/i18n/locales.ts';
import { setActiveLocale, t } from '../../src/shared/i18n/runtime.ts';
import type { ParkingCause } from '../../src/shared/upstream-types.ts';
import { BarChart, ChargingShareBar, LineChart, ParkingDrainCauseBar } from '../../src/web/components/Charts.tsx';
import type {
  BucketPoint,
  MonthlySourceShare,
  ParkingCauseShare,
  TimeSeriesPoint,
} from '../../src/web/lib/aggregate.ts';
import {
  clientXToRatio,
  clientXToSvgX,
  decideGestureAxis,
  findNearestBarIndex,
  findNearestLinePointIndex,
  findNearestShareSegmentIndex,
  formatBucketPeriod,
  formatLineTimestamp,
  isoWeekStartIso,
  SCRUB_THRESHOLD_PX,
  shareSegmentAnchorPct,
  tooltipPositionStyle,
} from '../../src/web/lib/chart-scrub.ts';
import { configureFormat } from '../../src/web/lib/format.ts';
import { setHapticsEnabled } from '../../src/web/lib/haptics.ts';

/** Minimal DOM shim supporting Preact `render()`, pointer/touch events, capture, and bounding rects. */
class MiniEvent {
  readonly type: string;
  readonly bubbles: boolean;
  readonly cancelable: boolean;
  readonly pointerId: number;
  readonly pointerType: string;
  readonly button: number;
  readonly buttons: number;
  readonly clientX: number;
  readonly clientY: number;
  readonly key: string;
  readonly touches: readonly { clientX: number; clientY: number }[] | undefined;
  target: MiniNode | null = null;
  currentTarget: MiniNode | null = null;
  defaultPrevented = false;
  propagationStopped = false;

  constructor(
    type: string,
    init?: {
      bubbles?: boolean;
      cancelable?: boolean;
      pointerId?: number;
      pointerType?: string;
      button?: number;
      buttons?: number;
      clientX?: number;
      clientY?: number;
      key?: string;
      touches?: readonly { clientX: number; clientY: number }[];
    },
  ) {
    this.type = type;
    this.bubbles = init?.bubbles ?? true;
    this.cancelable = init?.cancelable ?? true;
    this.pointerId = init?.pointerId ?? 1;
    this.pointerType = init?.pointerType ?? 'touch';
    this.button = init?.button ?? 0;
    this.buttons = init?.buttons ?? 1;
    this.clientX = init?.clientX ?? 0;
    this.clientY = init?.clientY ?? 0;
    this.key = init?.key ?? '';
    this.touches = init?.touches;
  }

  preventDefault(): void {
    if (this.cancelable) this.defaultPrevented = true;
  }

  stopPropagation(): void {
    this.propagationStopped = true;
  }
}

type MiniListener = (e: MiniEvent) => void;

class MiniNode {
  readonly nodeType: number;
  parentNode: MiniNode | null = null;
  childNodes: MiniNode[] = [];
  readonly ownerDocument: MiniDocument;
  private readonly listeners = new Map<string, Set<MiniListener>>();

  constructor(nodeType: number, ownerDocument: MiniDocument) {
    this.nodeType = nodeType;
    this.ownerDocument = ownerDocument;
  }

  get firstChild(): MiniNode | null {
    return this.childNodes[0] ?? null;
  }

  get nextSibling(): MiniNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
  }

  addEventListener(type: string, listener: MiniListener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: MiniListener): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatchEvent(event: MiniEvent): boolean {
    if (!event.target) event.target = this;
    let cursor: MiniNode | null = this;
    while (cursor) {
      event.currentTarget = cursor;
      const set = cursor.listeners.get(event.type);
      if (set) {
        for (const fn of [...set]) {
          fn.call(cursor, event);
        }
      }
      if (!event.bubbles || event.propagationStopped) break;
      cursor = cursor.parentNode;
    }
    return !event.defaultPrevented;
  }

  contains(other: MiniNode | null): boolean {
    let cursor = other;
    while (cursor) {
      if (cursor === this) return true;
      cursor = cursor.parentNode;
    }
    return false;
  }

  remove(): void {
    if (this.parentNode instanceof MiniElement) {
      this.parentNode.removeChild(this);
    }
  }
}

class MiniText extends MiniNode {
  data: string;
  constructor(data: string, ownerDocument: MiniDocument) {
    super(3, ownerDocument);
    this.data = data;
  }
}

interface MiniStyle {
  cssText: string;
  setProperty(k: string, v: string): void;
  [key: string]: string | ((k: string, v: string) => void);
}

class MiniElement extends MiniNode {
  readonly tagName: string;
  readonly localName: string;
  private readonly attrs = new Map<string, string>();
  readonly style: MiniStyle;
  rect = { left: 0, top: 0, width: 320, height: 152, right: 320, bottom: 152 };
  capturedPointers = new Set<number>();
  captureCalls: number[] = [];

  constructor(tagName: string, ownerDocument: MiniDocument) {
    super(1, ownerDocument);
    this.localName = tagName.toLowerCase();
    this.tagName = tagName.toUpperCase();
    const styleObj: MiniStyle = {
      cssText: '',
      setProperty(k: string, v: string) {
        styleObj[k] = v;
      },
    };
    this.style = styleObj;
  }

  get className(): string {
    return this.attrs.get('class') ?? '';
  }

  set className(val: string) {
    this.setAttribute('class', val);
  }

  get tabIndex(): number {
    const raw = this.attrs.get('tabindex');
    return raw === undefined ? -1 : Number(raw);
  }

  set tabIndex(val: number) {
    this.setAttribute('tabindex', String(val));
  }

  get textContent(): string {
    let out = '';
    for (const child of this.childNodes) {
      if (child instanceof MiniText) out += child.data;
      else if (child instanceof MiniElement) out += child.textContent;
    }
    return out;
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name.toLowerCase(), String(value));
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name.toLowerCase()) ?? null;
  }

  hasAttribute(name: string): boolean {
    return this.attrs.has(name.toLowerCase());
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name.toLowerCase());
  }

  getBoundingClientRect() {
    return this.rect;
  }

  setPointerCapture(id: number): void {
    this.capturedPointers.add(id);
    this.captureCalls.push(id);
  }

  releasePointerCapture(id: number): void {
    this.capturedPointers.delete(id);
  }

  hasPointerCapture(id: number): boolean {
    return this.capturedPointers.has(id);
  }

  appendChild<T extends MiniNode>(child: T): T {
    if (child.parentNode instanceof MiniElement) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  insertBefore<T extends MiniNode>(child: T, ref: MiniNode | null): T {
    if (!ref) return this.appendChild(child);
    if (child.parentNode instanceof MiniElement) child.parentNode.removeChild(child);
    const idx = this.childNodes.indexOf(ref);
    if (idx === -1) return this.appendChild(child);
    child.parentNode = this;
    this.childNodes.splice(idx, 0, child);
    return child;
  }

  removeChild<T extends MiniNode>(child: T): T {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  hasClass(cls: string): boolean {
    return this.className.split(/\s+/).includes(cls);
  }

  findAll(predicate: (el: MiniElement) => boolean): MiniElement[] {
    const out: MiniElement[] = [];
    const walk = (node: MiniNode) => {
      for (const child of node.childNodes) {
        if (child instanceof MiniElement) {
          if (predicate(child)) out.push(child);
          walk(child);
        }
      }
    };
    walk(this);
    return out;
  }

  findByClass(cls: string): MiniElement | null {
    return this.findAll((el) => el.hasClass(cls))[0] ?? null;
  }
}

class MiniDocument extends MiniNode {
  readonly body: MiniElement;

  constructor() {
    super(9, null as unknown as MiniDocument);
    this.body = new MiniElement('body', this);
    this.body.parentNode = this;
    this.childNodes.push(this.body);
  }

  createElement(tag: string): MiniElement {
    return new MiniElement(tag, this);
  }

  createElementNS(_ns: string, tag: string): MiniElement {
    return new MiniElement(tag, this);
  }

  createTextNode(text: string): MiniText {
    return new MiniText(text, this);
  }
}

function setupChartDom() {
  const doc = new MiniDocument();
  const container = doc.createElement('div');
  const outside = doc.createElement('button');
  doc.body.appendChild(container);
  doc.body.appendChild(outside);
  vi.stubGlobal('document', doc);
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => setTimeout(cb, 0));
  vi.stubGlobal('cancelAnimationFrame', (id: ReturnType<typeof setTimeout>) => clearTimeout(id));

  return {
    doc,
    container,
    outside,
    cleanup() {
      render(null, container as unknown as Element);
      vi.unstubAllGlobals();
    },
  };
}

/** Flush Preact's microtask re-renders and rAF-scheduled useEffect callbacks. */
async function flushEffects(): Promise<void> {
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

afterEach(() => {
  configureFormat({ locale: DEFAULT_LOCALE, timeZone: DEFAULT_TIME_ZONE });
  setActiveLocale('en');
  setHapticsEnabled(true);
});

describe('chart-scrub geometry and gesture helpers', () => {
  it('selects the nearest line chart point from an x position and clamps to ends', () => {
    const coords = [{ x: 36 }, { x: 100 }, { x: 220 }, { x: 312 }];
    expect(findNearestLinePointIndex(coords, 0)).toBe(0);
    expect(findNearestLinePointIndex(coords, 36)).toBe(0);
    expect(findNearestLinePointIndex(coords, 95)).toBe(1);
    expect(findNearestLinePointIndex(coords, 161)).toBe(2);
    expect(findNearestLinePointIndex(coords, 400)).toBe(3);
    expect(findNearestLinePointIndex([], 100)).toBe(-1);
  });

  it('selects the nearest bar from an x position within plot bounds', () => {
    // 4 bars across padL=34, plotW=278 -> step=69.5 -> slots [34..103.5], [103.5..173], [173..242.5], [242.5..312]
    expect(findNearestBarIndex(4, 0, 34, 278)).toBe(0);
    expect(findNearestBarIndex(4, 34, 34, 278)).toBe(0);
    expect(findNearestBarIndex(4, 104, 34, 278)).toBe(1);
    expect(findNearestBarIndex(4, 200, 34, 278)).toBe(2);
    expect(findNearestBarIndex(4, 312, 34, 278)).toBe(3);
    expect(findNearestBarIndex(4, 500, 34, 278)).toBe(3);
    expect(findNearestBarIndex(0, 100, 34, 278)).toBe(-1);
  });

  it('selects the nearest stacked share segment and computes anchor percentages', () => {
    const weights = [40, 60]; // 40% / 60%
    expect(findNearestShareSegmentIndex(weights, -0.2)).toBe(0);
    expect(findNearestShareSegmentIndex(weights, 0.2)).toBe(0);
    expect(findNearestShareSegmentIndex(weights, 0.4)).toBe(0);
    expect(findNearestShareSegmentIndex(weights, 0.41)).toBe(1);
    expect(findNearestShareSegmentIndex(weights, 1)).toBe(1);
    expect(findNearestShareSegmentIndex([], 0.5)).toBe(-1);

    expect(shareSegmentAnchorPct(weights, 0)).toBeCloseTo(20, 5);
    expect(shareSegmentAnchorPct(weights, 1)).toBeCloseTo(70, 5);
  });

  it('maps clientX to ratio and SVG coordinates safely', () => {
    expect(clientXToRatio(160, { left: 0, width: 320 })).toBe(0.5);
    expect(clientXToRatio(-20, { left: 0, width: 320 })).toBe(0);
    expect(clientXToRatio(500, { left: 0, width: 320 })).toBe(1);
    expect(clientXToRatio(100, { left: 0, width: 0 })).toBe(0);
    expect(clientXToSvgX(160, { left: 0, width: 320 }, 320)).toBe(160);
  });

  it('decides horizontal scrub vs vertical scroll with threshold and axis rules', () => {
    // Below threshold on both axes -> pending
    expect(decideGestureAxis(0, 0)).toBe('pending');
    expect(decideGestureAxis(SCRUB_THRESHOLD_PX - 1, SCRUB_THRESHOLD_PX - 1)).toBe('pending');
    expect(decideGestureAxis(-7, 6)).toBe('pending');

    // Horizontal (or diagonal with |dx| >= |dy|) past threshold -> scrubbing
    expect(decideGestureAxis(SCRUB_THRESHOLD_PX, 0)).toBe('scrubbing');
    expect(decideGestureAxis(-SCRUB_THRESHOLD_PX, 3)).toBe('scrubbing');
    expect(decideGestureAxis(10, 10)).toBe('scrubbing');

    // Vertical past threshold with |dy| > |dx| -> scrolling
    expect(decideGestureAxis(0, SCRUB_THRESHOLD_PX)).toBe('scrolling');
    expect(decideGestureAxis(4, -12)).toBe('scrolling');
    expect(decideGestureAxis(-9, 10)).toBe('scrolling');
  });

  it('computes ISO week Monday timestamps and locale-aware period/timestamp strings', () => {
    expect(isoWeekStartIso('2025-W03')).toBe('2025-01-13T12:00:00.000Z');
    expect(isoWeekStartIso('not-a-week')).toBeNull();

    configureFormat({ locale: 'fr-FR', timeZone: 'Europe/Madrid' });
    setActiveLocale('fr');
    const daily = formatBucketPeriod({ key: '2025-01-15', label: '15/01' });
    expect(daily).toContain('15');
    expect(daily).toContain('2025');

    const weekly = formatBucketPeriod({ key: '2025-W03', label: 'W03' });
    expect(weekly).toContain('Sem. 03');
    expect(weekly).toContain('13');

    const dt = formatLineTimestamp(Date.parse('2025-01-15T08:03:00Z'), 'datetime');
    expect(dt).toContain('09:03'); // CET = UTC+1

    expect(tooltipPositionStyle(0)).toEqual({ left: '0.00%', transform: 'translateX(0.00%)' });
    expect(tooltipPositionStyle(50)).toEqual({ left: '50.00%', transform: 'translateX(-50.00%)' });
    expect(tooltipPositionStyle(100)).toEqual({ left: '100.00%', transform: 'translateX(-100.00%)' });
  });
});

describe('interactive chart components (Preact DOM)', () => {
  const samplePoints: TimeSeriesPoint[] = [
    { ts: Date.parse('2025-01-10T08:00:00Z'), value: 515.3 },
    { ts: Date.parse('2025-01-12T08:00:00Z'), value: 512.0 },
    { ts: Date.parse('2025-01-14T08:00:00Z'), value: 510.4 },
  ];

  const sampleBuckets: BucketPoint[] = [
    { key: '2025-01-13', label: '13/01', value: 15 },
    { key: '2025-01-14', label: '14/01', value: 0 },
    { key: '2025-01-15', label: '15/01', value: 24.5 },
  ];

  const sampleShares: Record<ChargerClass, MonthlySourceShare> = {
    home: { cls: 'home', kwh: 40, pct: 40, cost: 6, sessions: 2 },
    supercharger: { cls: 'supercharger', kwh: 60, pct: 60, cost: 24, sessions: 1 },
    dc: { cls: 'dc', kwh: 0, pct: 0, cost: null, sessions: 0 },
    ac_other: { cls: 'ac_other', kwh: 0, pct: 0, cost: null, sessions: 0 },
  };

  const sampleParking: Record<ParkingCause, ParkingCauseShare> = {
    sentry: { cause: 'sentry', kwh: 3.0, pct: 75, sessions: 2 },
    climate: { cause: 'climate', kwh: 0, pct: 0, sessions: 0 },
    overheat_protection: { cause: 'overheat_protection', kwh: 0, pct: 0, sessions: 0 },
    standby: { cause: 'standby', kwh: 1.0, pct: 25, sessions: 1 },
  };

  it('LineChart scrubs horizontally, renders cursor/point/tooltip in active locale, and dismisses on release', async () => {
    const env = setupChartDom();
    const vibrate = vi.fn(() => true);
    vi.stubGlobal('navigator', { vibrate });
    configureFormat({ locale: 'fr-FR', timeZone: 'Europe/Madrid' });
    setActiveLocale('fr');

    try {
      render(h(LineChart, { points: samplePoints, unit: 'km' }), env.container as unknown as Element);
      await flushEffects();

      const svg = env.container.findByClass('chart-svg');
      expect(svg).not.toBeNull();
      expect(env.container.findByClass('chart-tooltip')).toBeNull();

      // Pointerdown must NOT preventDefault or capture on touch (keeps vertical scroll intact).
      const downEv = new MiniEvent('pointerdown', { pointerId: 7, pointerType: 'touch', clientX: 36, clientY: 60 });
      svg?.dispatchEvent(downEv);
      expect(downEv.defaultPrevented).toBe(false);
      expect(svg?.captureCalls).toEqual([]);

      // Horizontal drag past threshold enters scrub mode, captures pointer, and shows nearest point.
      const moveMid = new MiniEvent('pointermove', { pointerId: 7, pointerType: 'touch', clientX: 174, clientY: 61 });
      svg?.dispatchEvent(moveMid);
      await flushEffects();

      expect(moveMid.defaultPrevented).toBe(true);
      expect(svg?.captureCalls).toEqual([7]);
      expect(vibrate).toHaveBeenCalledTimes(1);

      const tooltip = env.container.findByClass('chart-tooltip');
      expect(tooltip).not.toBeNull();
      expect(tooltip?.textContent).toContain('512 km');
      expect(tooltip?.textContent).toContain('12');
      expect(tooltip?.textContent).toContain('2025');
      expect(env.container.findByClass('chart-cursor')).not.toBeNull();
      expect(env.container.findByClass('chart-point')).not.toBeNull();

      // Drag to last point -> updates value (French decimal comma) and triggers another light haptic tick.
      const moveEnd = new MiniEvent('pointermove', { pointerId: 7, pointerType: 'touch', clientX: 312, clientY: 61 });
      svg?.dispatchEvent(moveEnd);
      await flushEffects();

      expect(env.container.findByClass('chart-tooltip')?.textContent).toContain('510,4 km');
      expect(env.container.findByClass('sr-only')?.textContent).toContain('510,4 km');
      expect(vibrate).toHaveBeenCalledTimes(2);

      // Releasing finger dismisses tooltip, cursor, and live readout immediately.
      const upEv = new MiniEvent('pointerup', { pointerId: 7, pointerType: 'touch', clientX: 312, clientY: 61 });
      svg?.dispatchEvent(upEv);
      await flushEffects();

      expect(env.container.findByClass('chart-tooltip')).toBeNull();
      expect(env.container.findByClass('chart-cursor')).toBeNull();
      expect(env.container.findByClass('sr-only')?.textContent).toBe('');
    } finally {
      env.cleanup();
    }
  });

  it('LineChart ignores vertical scroll gestures without calling preventDefault or showing a tooltip', async () => {
    const env = setupChartDom();
    try {
      render(
        h(LineChart, { points: samplePoints, unit: '%', timestampStyle: 'datetime' }),
        env.container as unknown as Element,
      );
      await flushEffects();

      const svg = env.container.findByClass('chart-svg');
      const downEv = new MiniEvent('pointerdown', { pointerId: 3, pointerType: 'touch', clientX: 120, clientY: 40 });
      svg?.dispatchEvent(downEv);
      expect(downEv.defaultPrevented).toBe(false);

      // Vertical swipe (dy = 16 > dx = 3) locks to scrolling.
      const scrollMove = new MiniEvent('pointermove', {
        pointerId: 3,
        pointerType: 'touch',
        clientX: 123,
        clientY: 56,
      });
      svg?.dispatchEvent(scrollMove);
      await flushEffects();

      expect(scrollMove.defaultPrevented).toBe(false);
      expect(svg?.captureCalls).toEqual([]);
      expect(env.container.findByClass('chart-tooltip')).toBeNull();

      // Even if finger later drifts horizontally during the same scroll, stay in scroll mode.
      const driftMove = new MiniEvent('pointermove', {
        pointerId: 3,
        pointerType: 'touch',
        clientX: 200,
        clientY: 70,
      });
      svg?.dispatchEvent(driftMove);
      await flushEffects();

      expect(driftMove.defaultPrevented).toBe(false);
      expect(env.container.findByClass('chart-tooltip')).toBeNull();

      svg?.dispatchEvent(new MiniEvent('pointerup', { pointerId: 3, pointerType: 'touch', clientX: 200, clientY: 70 }));
      await flushEffects();
      expect(env.container.findByClass('chart-tooltip')).toBeNull();
    } finally {
      env.cleanup();
    }
  });

  it('touchmove only calls preventDefault and stopPropagation after horizontal scrub is confirmed', async () => {
    const env = setupChartDom();
    try {
      render(h(LineChart, { points: samplePoints, unit: 'km' }), env.container as unknown as Element);
      await flushEffects();
      const svg = env.container.findByClass('chart-svg');

      // 1. Vertical touchmove leaves scrolling & PullToRefresh completely untouched.
      svg?.dispatchEvent(
        new MiniEvent('pointerdown', { pointerId: 1, pointerType: 'touch', clientX: 100, clientY: 40 }),
      );
      const vertTouch = new MiniEvent('touchmove', { touches: [{ clientX: 102, clientY: 54 }] });
      svg?.dispatchEvent(vertTouch);
      expect(vertTouch.defaultPrevented).toBe(false);
      expect(vertTouch.propagationStopped).toBe(false);
      svg?.dispatchEvent(new MiniEvent('pointerup', { pointerId: 1, pointerType: 'touch', clientX: 102, clientY: 54 }));

      // 2. Horizontal touchmove past threshold locks scrubbing, captures pointer, and prevents PullToRefresh drift.
      svg?.dispatchEvent(
        new MiniEvent('pointerdown', { pointerId: 2, pointerType: 'touch', clientX: 100, clientY: 40 }),
      );
      const horizTouch = new MiniEvent('touchmove', { touches: [{ clientX: 115, clientY: 42 }] });
      svg?.dispatchEvent(horizTouch);
      expect(horizTouch.defaultPrevented).toBe(true);
      expect(horizTouch.propagationStopped).toBe(true);
      expect(svg?.captureCalls).toContain(2);
      svg?.dispatchEvent(new MiniEvent('pointerup', { pointerId: 2, pointerType: 'touch', clientX: 115, clientY: 42 }));
    } finally {
      env.cleanup();
    }
  });

  it('BarChart scrubs bars with locale date/unit tooltip and dismisses on pointercancel', async () => {
    const env = setupChartDom();
    configureFormat({ locale: 'en-GB', timeZone: 'UTC' });
    setActiveLocale('en');

    try {
      render(h(BarChart, { buckets: sampleBuckets, unit: 'km' }), env.container as unknown as Element);
      await flushEffects();

      const svg = env.container.findByClass('chart-svg');
      expect(svg).not.toBeNull();

      svg?.dispatchEvent(
        new MiniEvent('pointerdown', { pointerId: 5, pointerType: 'touch', clientX: 50, clientY: 50 }),
      );
      // Drag right to last bar (x=280 -> slot 2: 2025-01-15, 24.5 km)
      svg?.dispatchEvent(
        new MiniEvent('pointermove', { pointerId: 5, pointerType: 'touch', clientX: 280, clientY: 51 }),
      );
      await flushEffects();

      const tooltip = env.container.findByClass('chart-tooltip');
      expect(tooltip?.textContent).toContain('24.5 km');
      expect(tooltip?.textContent).toContain('15 Jan 2025');
      expect(env.container.findByClass('chart-cursor')).not.toBeNull();
      expect(env.container.findByClass('chart-bar--active')).not.toBeNull();

      // Browser taking over the gesture (pointercancel) dismisses cleanly.
      svg?.dispatchEvent(new MiniEvent('pointercancel', { pointerId: 5, pointerType: 'touch' }));
      await flushEffects();
      expect(env.container.findByClass('chart-tooltip')).toBeNull();
      expect(env.container.findByClass('chart-cursor')).toBeNull();
    } finally {
      env.cleanup();
    }
  });

  it('BarChart formats weekly ISO buckets in the active locale and supports keyboard navigation', async () => {
    const env = setupChartDom();
    configureFormat({ locale: 'de-DE', timeZone: 'Europe/Madrid' });
    setActiveLocale('de');

    try {
      const weekly: BucketPoint[] = [
        { key: '2025-W02', label: 'W02', value: 18.2 },
        { key: '2025-W03', label: 'W03', value: 35.5 },
      ];
      render(h(BarChart, { buckets: weekly, unit: 'kWh' }), env.container as unknown as Element);
      await flushEffects();

      expect(env.container.findByClass('chart-summary')?.textContent).toContain('Gesamt');
      const svg = env.container.findByClass('chart-svg');

      // Keyboard ArrowRight selects first bar, ArrowRight again selects W03, Escape dismisses.
      svg?.dispatchEvent(new MiniEvent('keydown', { key: 'ArrowRight' }));
      await flushEffects();
      expect(env.container.findByClass('chart-tooltip')?.textContent).toContain('KW 02');
      expect(env.container.findByClass('chart-tooltip')?.textContent).toContain('18,2 kWh');

      svg?.dispatchEvent(new MiniEvent('keydown', { key: 'ArrowRight' }));
      await flushEffects();
      expect(env.container.findByClass('chart-tooltip')?.textContent).toContain('KW 03');
      expect(env.container.findByClass('chart-tooltip')?.textContent).toContain('35,5 kWh');

      svg?.dispatchEvent(new MiniEvent('keydown', { key: 'Escape' }));
      await flushEffects();
      expect(env.container.findByClass('chart-tooltip')).toBeNull();
    } finally {
      env.cleanup();
    }
  });

  it('ChargingShareBar and ParkingDrainCauseBar highlight touched segments with month label and dismiss on outside tap', async () => {
    const env = setupChartDom();
    configureFormat({ locale: 'en-GB', timeZone: 'UTC' });
    setActiveLocale('en');

    try {
      render(
        h(ChargingShareBar, { shares: sampleShares, monthLabel: 'Jan 2025' }),
        env.container as unknown as Element,
      );
      await flushEffects();

      const track = env.container.findByClass('share__track');
      expect(track).not.toBeNull();
      if (track) track.rect = { left: 0, top: 0, width: 200, height: 34, right: 200, bottom: 34 };

      // Stationary tap at x=150 (75% -> supercharger segment: 60.0 kWh · 60%)
      track?.dispatchEvent(
        new MiniEvent('pointerdown', { pointerId: 9, pointerType: 'touch', clientX: 150, clientY: 16 }),
      );
      track?.dispatchEvent(
        new MiniEvent('pointerup', { pointerId: 9, pointerType: 'touch', clientX: 150, clientY: 16 }),
      );
      await flushEffects();

      const tooltip = env.container.findByClass('chart-tooltip');
      expect(tooltip?.textContent).toContain('Supercharger');
      expect(tooltip?.textContent).toContain('60.0 kWh');
      expect(tooltip?.textContent).toContain('60%');
      expect(tooltip?.textContent).toContain('Jan 2025');
      expect(env.container.findByClass('share__seg--active')).not.toBeNull();
      expect(env.container.findByClass('share__item--active')).not.toBeNull();

      // Tapping outside the chart dismisses the pinned tooltip.
      env.outside.dispatchEvent(new MiniEvent('pointerdown', { pointerId: 10, pointerType: 'touch' }));
      await flushEffects();
      expect(env.container.findByClass('chart-tooltip')).toBeNull();

      // Now verify ParkingDrainCauseBar horizontal scrub + dismiss on release.
      render(
        h(ParkingDrainCauseBar, { byCause: sampleParking, monthLabel: 'Jan 2025' }),
        env.container as unknown as Element,
      );
      await flushEffects();

      const parkingTrack = env.container.findByClass('share__track');
      if (parkingTrack) parkingTrack.rect = { left: 0, top: 0, width: 200, height: 34, right: 200, bottom: 34 };

      parkingTrack?.dispatchEvent(
        new MiniEvent('pointerdown', { pointerId: 11, pointerType: 'touch', clientX: 40, clientY: 16 }),
      );
      // Drag into standby segment (last 25%: x=180 / 200 = 0.90)
      parkingTrack?.dispatchEvent(
        new MiniEvent('pointermove', { pointerId: 11, pointerType: 'touch', clientX: 180, clientY: 16 }),
      );
      await flushEffects();

      const parkingTooltip = env.container.findByClass('chart-tooltip');
      expect(parkingTooltip?.textContent).toContain('Standby');
      expect(parkingTooltip?.textContent).toContain('1.0 kWh');
      expect(parkingTooltip?.textContent).toContain('25%');
      expect(parkingTooltip?.textContent).toContain('Jan 2025');

      parkingTrack?.dispatchEvent(
        new MiniEvent('pointerup', { pointerId: 11, pointerType: 'touch', clientX: 180, clientY: 16 }),
      );
      await flushEffects();
      expect(env.container.findByClass('chart-tooltip')).toBeNull();
    } finally {
      env.cleanup();
    }
  });

  it('keeps empty-state charts completely non-interactive', async () => {
    const env = setupChartDom();
    try {
      render(h(LineChart, { points: [{ ts: 1, value: 50 }], unit: '%' }), env.container as unknown as Element);
      expect(env.container.findByClass('chart-empty')).not.toBeNull();
      expect(env.container.findByClass('chart-interactive')).toBeNull();

      render(h(BarChart, { buckets: [], unit: 'km' }), env.container as unknown as Element);
      expect(env.container.findByClass('chart-empty')).not.toBeNull();
      expect(env.container.findByClass('chart-interactive')).toBeNull();
    } finally {
      env.cleanup();
    }
  });
});

describe('chart i18n keys', () => {
  it('defines all new chart i18n keys with required placeholders in all 8 locales', () => {
    for (const locale of LOCALES) {
      const stats = catalogs[locale].stats;
      expect(stats.total.trim().length, `${locale}.stats.total`).toBeGreaterThan(0);
      expect(stats.weekPeriod, `${locale}.stats.weekPeriod`).toContain('{week}');
      expect(stats.weekPeriod, `${locale}.stats.weekPeriod`).toContain('{date}');
      expect(stats.lineChartLabel, `${locale}.stats.lineChartLabel`).toContain('{unit}');
      expect(stats.barChartLabel, `${locale}.stats.barChartLabel`).toContain('{unit}');
      expect(t('stats.weekPeriod', { week: '03', date: '13 Jan 2025' }, locale)).toContain('03');
    }
  });
});
