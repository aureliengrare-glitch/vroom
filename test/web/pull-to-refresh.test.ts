import { h, options, render } from 'preact';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PullGauge } from '../../src/web/components/PullGauge.tsx';
import { PullToRefresh } from '../../src/web/components/PullToRefresh.tsx';
import { setHapticsEnabled } from '../../src/web/lib/haptics.ts';
import {
  computeNeedleAngle,
  computePullProgress,
  dampPullDistance,
  evaluatePullMove,
  evaluatePullRelease,
  HAPTIC_CROSS_PATTERN,
  HAPTIC_RELEASE_PATTERN,
  isChartOrigin,
  NEEDLE_MAX_DEG,
  NEEDLE_MIN_DEG,
  NEEDLE_OVERSHOOT_DEG,
  PULL_MAX_PX,
  PULL_MIN_LOADING_MS,
  PULL_RETRACT_MS,
  PULL_TRIGGER_PX,
  remainingLoadingMs,
  shouldStartPull,
} from '../../src/web/lib/pull-to-refresh.ts';

class TouchShimEvent {
  readonly type: string;
  readonly bubbles: boolean;
  readonly touches: readonly { clientX: number; clientY: number }[];
  target: ShimNode | null = null;
  currentTarget: ShimNode | null = null;

  constructor(type: string, touches: readonly { clientX: number; clientY: number }[] = []) {
    this.type = type;
    this.bubbles = true;
    this.touches = touches;
  }
}

type ShimListener = (e: TouchShimEvent) => void;

class ShimNode {
  readonly nodeType: number;
  parentNode: ShimNode | null = null;
  childNodes: ShimNode[] = [];
  readonly ownerDocument: ShimDocument;
  private readonly listeners = new Map<string, Set<ShimListener>>();

  constructor(nodeType: number, ownerDocument: ShimDocument) {
    this.nodeType = nodeType;
    this.ownerDocument = ownerDocument;
  }

  get parentElement(): ShimElement | null {
    return this.parentNode instanceof ShimElement ? this.parentNode : null;
  }

  get firstChild(): ShimNode | null {
    return this.childNodes[0] ?? null;
  }

  get nextSibling(): ShimNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
  }

  addEventListener(type: string, listener: ShimListener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: ShimListener): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatchEvent(event: TouchShimEvent): void {
    if (!event.target) event.target = this;
    let cursor: ShimNode | null = this;
    while (cursor) {
      event.currentTarget = cursor;
      const set = cursor.listeners.get(event.type);
      if (set) {
        for (const fn of [...set]) fn.call(cursor, event);
      }
      if (!event.bubbles) break;
      cursor = cursor.parentNode;
    }
  }
}

class ShimText extends ShimNode {
  data: string;
  constructor(data: string, ownerDocument: ShimDocument) {
    super(3, ownerDocument);
    this.data = data;
  }
}

interface ShimStyle {
  cssText: string;
  setProperty(k: string, v: string): void;
  getPropertyValue(k: string): string;
  [key: string]: string | ((k: string, v: string) => void) | ((k: string) => string);
}

class ShimElement extends ShimNode {
  readonly tagName: string;
  readonly localName: string;
  private readonly attrs = new Map<string, string>();
  readonly style: ShimStyle;

  constructor(tagName: string, ownerDocument: ShimDocument) {
    super(1, ownerDocument);
    this.localName = tagName.toLowerCase();
    this.tagName = tagName.toUpperCase();
    const props = new Map<string, string>();
    const styleObj: ShimStyle = {
      cssText: '',
      setProperty(k: string, v: string) {
        props.set(k, v);
        styleObj[k] = v;
      },
      getPropertyValue(k: string) {
        return props.get(k) ?? '';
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

  get textContent(): string {
    return this.childNodes
      .map((n) => (n instanceof ShimText ? n.data : n instanceof ShimElement ? n.textContent : ''))
      .join('');
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, String(value));
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name);
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  appendChild<T extends ShimNode>(child: T): T {
    if (child.parentNode instanceof ShimElement) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  insertBefore<T extends ShimNode>(child: T, ref: ShimNode | null): T {
    if (!ref) return this.appendChild(child);
    if (child.parentNode instanceof ShimElement) child.parentNode.removeChild(child);
    const idx = this.childNodes.indexOf(ref);
    child.parentNode = this;
    if (idx < 0) this.childNodes.push(child);
    else this.childNodes.splice(idx, 0, child);
    return child;
  }

  removeChild<T extends ShimNode>(child: T): T {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  matchesSelector(selector: string): boolean {
    const classes = this.className.split(/\s+/).filter(Boolean);
    for (const part of selector.split(',').map((s) => s.trim())) {
      if (part.startsWith('.') && classes.includes(part.slice(1))) return true;
      if (part.startsWith('[') && part.endsWith(']')) {
        const attr = part.slice(1, -1);
        if (this.attrs.has(attr)) return true;
      }
      if (part.toLowerCase() === this.localName) return true;
    }
    return false;
  }

  closest(selector: string): ShimElement | null {
    let cursor: ShimElement | null = this;
    while (cursor) {
      if (cursor.matchesSelector(selector)) return cursor;
      cursor = cursor.parentElement;
    }
    return null;
  }

  querySelector(selector: string): ShimElement | null {
    for (const child of this.childNodes) {
      if (child instanceof ShimElement) {
        if (child.matchesSelector(selector)) return child;
        const found = child.querySelector(selector);
        if (found) return found;
      }
    }
    return null;
  }
}

class ShimDocument {
  readonly body: ShimElement;
  constructor() {
    this.body = new ShimElement('body', this);
  }
  createElement(tag: string): ShimElement {
    return new ShimElement(tag, this);
  }
  createElementNS(_ns: string, tag: string): ShimElement {
    return new ShimElement(tag, this);
  }
  createTextNode(text: string): ShimText {
    return new ShimText(text, this);
  }
}

const origPreactRaf = options.requestAnimationFrame;

function installDomEnv(opts: { reducedMotion?: boolean; scrollY?: number; vibrate?: ReturnType<typeof vi.fn> } = {}) {
  const doc = new ShimDocument();
  const root = doc.createElement('div');
  doc.body.appendChild(root);
  const vibrate = opts.vibrate ?? vi.fn(() => true);
  let scrollY = opts.scrollY ?? 0;

  const win = {
    get scrollY() {
      return scrollY;
    },
    set scrollY(v: number) {
      scrollY = v;
    },
    matchMedia: (query: string) => ({
      matches: Boolean(opts.reducedMotion) && query.includes('prefers-reduced-motion'),
    }),
  };

  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', win);
  vi.stubGlobal('navigator', { vibrate });
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    cb(Date.now());
    return 1;
  });
  vi.stubGlobal('cancelAnimationFrame', () => {});
  options.requestAnimationFrame = (cb) => cb();

  return { doc, root, win, vibrate };
}

afterEach(() => {
  if (origPreactRaf === undefined) {
    delete options.requestAnimationFrame;
  } else {
    options.requestAnimationFrame = origPreactRaf;
  }
  vi.useRealTimers();
  vi.unstubAllGlobals();
  setHapticsEnabled(true);
});

describe('pull-to-refresh pure logic', () => {
  it('damps raw pull distance and clamps progress to [0, 1]', () => {
    expect(dampPullDistance(-10)).toBe(0);
    expect(dampPullDistance(0)).toBe(0);
    expect(dampPullDistance(Number.NaN)).toBe(0);
    expect(dampPullDistance(100)).toBeCloseTo(45, 6);
    expect(dampPullDistance(500)).toBe(PULL_MAX_PX);

    expect(computePullProgress(-5)).toBe(0);
    expect(computePullProgress(0)).toBe(0);
    expect(computePullProgress(PULL_TRIGGER_PX / 2)).toBeCloseTo(0.5, 6);
    expect(computePullProgress(PULL_TRIGGER_PX)).toBe(1);
    expect(computePullProgress(PULL_MAX_PX)).toBe(1);
  });

  it('maps needle angle linearly while pulling, overshoots when ready, and suppresses overshoot on reduced motion', () => {
    expect(computeNeedleAngle(0, 'idle')).toBe(NEEDLE_MIN_DEG);
    expect(computeNeedleAngle(0.5, 'retracting')).toBe(NEEDLE_MIN_DEG);
    expect(computeNeedleAngle(0, 'pulling')).toBe(-90);
    expect(computeNeedleAngle(0.5, 'pulling')).toBe(0);
    expect(computeNeedleAngle(1, 'pulling')).toBe(90);
    expect(computeNeedleAngle(1, 'ready', false)).toBe(NEEDLE_OVERSHOOT_DEG);
    expect(computeNeedleAngle(1, 'ready', true)).toBe(NEEDLE_MAX_DEG);
    expect(computeNeedleAngle(1, 'loading', true)).toBe(NEEDLE_MAX_DEG);
  });

  it('tracks threshold crossing and re-arms haptic when pulled back below threshold', () => {
    const start = { startX: 100, startY: 50, scrollY: 0, touchCount: 1 };

    // Halfway pull -> pulling, no haptic
    const mid = evaluatePullMove({ ...start, state: 'idle', currentX: 100, currentY: 110, armedHaptic: true });
    expect(mid.state).toBe('pulling');
    expect(mid.fireCrossHaptic).toBe(false);
    expect(mid.armedHaptic).toBe(true);

    // Cross threshold (dy = 130 -> damped 58.5 >= 56) -> ready + fire haptic + disarm
    const cross1 = evaluatePullMove({ ...start, state: 'pulling', currentX: 100, currentY: 180, armedHaptic: true });
    expect(cross1.state).toBe('ready');
    expect(cross1.fireCrossHaptic).toBe(true);
    expect(cross1.armedHaptic).toBe(false);

    // Still past threshold -> no duplicate haptic
    const cross2 = evaluatePullMove({ ...start, state: 'ready', currentX: 100, currentY: 200, armedHaptic: false });
    expect(cross2.state).toBe('ready');
    expect(cross2.fireCrossHaptic).toBe(false);
    expect(cross2.armedHaptic).toBe(false);

    // Pull back below threshold -> pulling + re-arms haptic
    const back = evaluatePullMove({ ...start, state: 'ready', currentX: 100, currentY: 110, armedHaptic: false });
    expect(back.state).toBe('pulling');
    expect(back.fireCrossHaptic).toBe(false);
    expect(back.armedHaptic).toBe(true);

    // Cross again -> fires haptic again
    const crossAgain = evaluatePullMove({
      ...start,
      state: 'pulling',
      currentX: 100,
      currentY: 185,
      armedHaptic: true,
    });
    expect(crossAgain.state).toBe('ready');
    expect(crossAgain.fireCrossHaptic).toBe(true);
  });

  it('rejects horizontal scrubs, scrollY > 0, multi-touch, busy states, and chart origins', () => {
    const chartEl = { closest: (sel: string) => (sel.includes('.chart-wrap') ? {} : null) };
    const plainEl = { closest: () => null };
    const textInChart = { parentElement: chartEl };

    expect(isChartOrigin(chartEl)).toBe(true);
    expect(isChartOrigin(textInChart)).toBe(true);
    expect(isChartOrigin(plainEl)).toBe(false);
    expect(isChartOrigin(null)).toBe(false);

    expect(shouldStartPull({ state: 'idle', scrollY: 0, touchCount: 1, target: plainEl })).toBe(true);
    expect(shouldStartPull({ state: 'idle', scrollY: 12, touchCount: 1, target: plainEl })).toBe(false);
    expect(shouldStartPull({ state: 'idle', scrollY: 0, touchCount: 2, target: plainEl })).toBe(false);
    expect(shouldStartPull({ state: 'loading', scrollY: 0, touchCount: 1, target: plainEl })).toBe(false);
    expect(shouldStartPull({ state: 'retracting', scrollY: 0, touchCount: 1, target: plainEl })).toBe(false);
    expect(shouldStartPull({ state: 'idle', scrollY: 0, touchCount: 1, target: chartEl })).toBe(false);

    // Horizontal drag cancels pull
    const horiz = evaluatePullMove({
      state: 'idle',
      startX: 100,
      startY: 100,
      currentX: 120,
      currentY: 105,
      scrollY: 0,
      touchCount: 1,
      armedHaptic: true,
    });
    expect(horiz.shouldCancel).toBe(true);
    expect(horiz.state).toBe('idle');

    // Multi-touch during pull cancels
    const multi = evaluatePullMove({
      state: 'pulling',
      startX: 100,
      startY: 100,
      currentX: 100,
      currentY: 160,
      scrollY: 0,
      touchCount: 2,
      armedHaptic: true,
    });
    expect(multi.shouldCancel).toBe(true);

    // scrollY > 0 during pull cancels
    const scrolled = evaluatePullMove({
      state: 'pulling',
      startX: 100,
      startY: 100,
      currentX: 100,
      currentY: 160,
      scrollY: 5,
      touchCount: 1,
      armedHaptic: true,
    });
    expect(scrolled.shouldCancel).toBe(true);
  });

  it('computes release transitions and minimum display time across edge cases', () => {
    expect(evaluatePullRelease('ready', false)).toEqual({
      nextState: 'loading',
      triggerRefresh: true,
      fireReleaseHaptic: true,
    });
    expect(evaluatePullRelease('pulling', false)).toEqual({
      nextState: 'retracting',
      triggerRefresh: false,
      fireReleaseHaptic: false,
    });
    expect(evaluatePullRelease('pulling', true)).toEqual({
      nextState: 'idle',
      triggerRefresh: false,
      fireReleaseHaptic: false,
    });

    // Still refreshing -> null
    expect(remainingLoadingMs(1000, null, 1200)).toBeNull();
    // Flipped true -> false instantly at 1020 -> 580 ms left
    expect(remainingLoadingMs(1000, 1020, 1020)).toBe(580);
    // Refresh lasted longer than 600 ms -> 0 ms left
    expect(remainingLoadingMs(1000, 1900, 1900)).toBe(0);
    // Exact boundary -> 0 ms
    expect(remainingLoadingMs(1000, 1600, 1600)).toBe(0);
  });
});

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  vi.advanceTimersByTime(0);
  await Promise.resolve();
}

describe('PullToRefresh component', () => {
  it('holds loading for at least 600ms, retracts, fires threshold+release haptics, and ignores a second pull while busy', async () => {
    vi.useFakeTimers();
    const { root, vibrate } = installDomEnv();
    const onRefresh = vi.fn();

    const mount = async (refreshing: boolean) => {
      render(
        h(PullToRefresh, { onRefresh, refreshing, children: h('div', { class: 'view-body' }, 'Content') }),
        root as unknown as Element,
      );
      await flush();
    };
    await mount(false);

    const ptr = root.querySelector('.ptr');
    expect(ptr?.getAttribute('data-ptr-state')).toBe('idle');

    // Start pull, move past threshold (dy = 140 -> damped 63 >= 56), release
    ptr?.dispatchEvent(new TouchShimEvent('touchstart', [{ clientX: 120, clientY: 50 }]));
    ptr?.dispatchEvent(new TouchShimEvent('touchmove', [{ clientX: 120, clientY: 190 }]));
    await flush();
    expect(ptr?.getAttribute('data-ptr-state')).toBe('ready');
    expect(vibrate).toHaveBeenCalledTimes(1);
    expect(vibrate).toHaveBeenLastCalledWith(HAPTIC_CROSS_PATTERN);

    ptr?.dispatchEvent(new TouchShimEvent('touchend', []));
    await flush();
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(vibrate).toHaveBeenCalledTimes(2);
    expect(vibrate).toHaveBeenLastCalledWith(HAPTIC_RELEASE_PATTERN);
    expect(ptr?.getAttribute('data-ptr-state')).toBe('loading');

    // Simulate refreshing flipping true -> false almost instantly (after 50 ms)
    vi.advanceTimersByTime(20);
    await mount(true);
    vi.advanceTimersByTime(30);
    await mount(false);

    // Must still be in loading state at 599 ms total
    vi.advanceTimersByTime(PULL_MIN_LOADING_MS - 51);
    await flush();
    expect(ptr?.getAttribute('data-ptr-state')).toBe('loading');

    // Second pull during loading must be ignored safely
    ptr?.dispatchEvent(new TouchShimEvent('touchstart', [{ clientX: 120, clientY: 50 }]));
    ptr?.dispatchEvent(new TouchShimEvent('touchmove', [{ clientX: 120, clientY: 200 }]));
    ptr?.dispatchEvent(new TouchShimEvent('touchend', []));
    await flush();
    expect(onRefresh).toHaveBeenCalledTimes(1);

    // At 600 ms total -> transitions to retracting
    vi.advanceTimersByTime(1);
    await flush();
    expect(ptr?.getAttribute('data-ptr-state')).toBe('retracting');

    // After 250 ms retract -> idle
    vi.advanceTimersByTime(PULL_RETRACT_MS);
    await flush();
    expect(ptr?.getAttribute('data-ptr-state')).toBe('idle');
  });

  it('stays loading past 600ms when refreshing is still true, then retracts when done', async () => {
    vi.useFakeTimers();
    const { root } = installDomEnv();
    const onRefresh = vi.fn();

    const mount = async (refreshing: boolean) => {
      render(h(PullToRefresh, { onRefresh, refreshing, children: h('div', null, 'Body') }), root as unknown as Element);
      await flush();
    };
    await mount(false);

    const ptr = root.querySelector('.ptr');
    ptr?.dispatchEvent(new TouchShimEvent('touchstart', [{ clientX: 50, clientY: 20 }]));
    ptr?.dispatchEvent(new TouchShimEvent('touchmove', [{ clientX: 50, clientY: 180 }]));
    ptr?.dispatchEvent(new TouchShimEvent('touchend', []));
    await flush();
    await mount(true);

    vi.advanceTimersByTime(1000);
    await flush();
    expect(ptr?.getAttribute('data-ptr-state')).toBe('loading');

    await mount(false);
    expect(ptr?.getAttribute('data-ptr-state')).toBe('retracting');
    vi.advanceTimersByTime(PULL_RETRACT_MS);
    await flush();
    expect(ptr?.getAttribute('data-ptr-state')).toBe('idle');
  });

  it('does not fire haptics when haptics are disabled and ignores chart-origin pulls', async () => {
    vi.useFakeTimers();
    const { root, vibrate } = installDomEnv();
    setHapticsEnabled(false);
    const onRefresh = vi.fn();

    render(
      h(PullToRefresh, {
        onRefresh,
        refreshing: false,
        children: h('div', { class: 'chart-wrap' }, h('div', { class: 'chart-interactive' }, 'Chart')),
      }),
      root as unknown as Element,
    );
    await flush();

    const ptr = root.querySelector('.ptr');
    const chart = root.querySelector('.chart-interactive');

    // Pull starting on chart must not start pull-to-refresh
    chart?.dispatchEvent(new TouchShimEvent('touchstart', [{ clientX: 50, clientY: 20 }]));
    chart?.dispatchEvent(new TouchShimEvent('touchmove', [{ clientX: 50, clientY: 200 }]));
    chart?.dispatchEvent(new TouchShimEvent('touchend', []));
    await flush();
    expect(ptr?.getAttribute('data-ptr-state')).toBe('idle');
    expect(onRefresh).not.toHaveBeenCalled();

    // Pull on ptr wrapper triggers refresh without firing vibrate when haptics disabled
    ptr?.dispatchEvent(new TouchShimEvent('touchstart', [{ clientX: 50, clientY: 20 }]));
    ptr?.dispatchEvent(new TouchShimEvent('touchmove', [{ clientX: 50, clientY: 200 }]));
    ptr?.dispatchEvent(new TouchShimEvent('touchend', []));
    await flush();
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(vibrate).not.toHaveBeenCalled();
  });

  it('retracts immediately without animation under prefers-reduced-motion', async () => {
    vi.useFakeTimers();
    const { root } = installDomEnv({ reducedMotion: true });
    const onRefresh = vi.fn();

    render(
      h(PullToRefresh, { onRefresh, refreshing: false, children: h('div', null, 'Body') }),
      root as unknown as Element,
    );
    await flush();
    const ptr = root.querySelector('.ptr');

    ptr?.dispatchEvent(new TouchShimEvent('touchstart', [{ clientX: 50, clientY: 20 }]));
    ptr?.dispatchEvent(new TouchShimEvent('touchmove', [{ clientX: 50, clientY: 200 }]));
    ptr?.dispatchEvent(new TouchShimEvent('touchend', []));
    await flush();
    expect(ptr?.getAttribute('data-ptr-state')).toBe('loading');

    vi.advanceTimersByTime(PULL_MIN_LOADING_MS);
    await flush();
    expect(ptr?.getAttribute('data-ptr-state')).toBe('idle');
  });

  it('renders standalone PullGauge with progress and reduced-motion classes', () => {
    const { root } = installDomEnv();
    render(h(PullGauge, { progress: 0.5, state: 'pulling' }), root as unknown as Element);
    const gauge = root.querySelector('.ptr-gauge');
    expect(gauge?.className).toContain('ptr-gauge--pulling');

    render(h(PullGauge, { progress: 1, state: 'loading', reducedMotion: true }), root as unknown as Element);
    const reduced = root.querySelector('.ptr-gauge');
    expect(reduced?.className).toContain('ptr-gauge--reduced');
    expect(reduced?.className).toContain('ptr-gauge--loading');
  });
});
