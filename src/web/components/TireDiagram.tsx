import type { Corner, TireStatus } from '../../shared/signals.ts';
import { formatNumber, MISSING } from '../lib/format.ts';

export type TireTone = 'ok' | 'warn' | 'danger' | 'unknown';

export interface CornerEval {
  corner: Corner;
  label: string;
  pressureBar: number | null;
  soft: boolean;
  hard: boolean;
  low: boolean;
  tone: TireTone;
}

const CORNER_LABELS: Record<Corner, string> = {
  fl: 'Front left',
  fr: 'Front right',
  rl: 'Rear left',
  rr: 'Rear right',
};

export function evaluateTires(tires: TireStatus, lowThresholdBar: number): CornerEval[] {
  const corners: Corner[] = ['fl', 'fr', 'rl', 'rr'];
  return corners.map((corner) => {
    const pressureBar = tires.pressures[corner]?.value ?? null;
    const soft = tires.softWarnings?.value[corner] ?? false;
    const hard = tires.hardWarnings?.value[corner] ?? false;
    const low = pressureBar !== null && pressureBar < lowThresholdBar;
    let tone: TireTone = 'unknown';
    if (hard) tone = 'danger';
    else if (soft || low) tone = 'warn';
    else if (pressureBar !== null) tone = 'ok';
    return { corner, label: CORNER_LABELS[corner], pressureBar, soft, hard, low, tone };
  });
}

export function hasAnyTireData(tires: TireStatus): boolean {
  return (
    tires.pressures.fl !== null ||
    tires.pressures.fr !== null ||
    tires.pressures.rl !== null ||
    tires.pressures.rr !== null
  );
}

function TirePill({ item, side }: { item: CornerEval; side: 'left' | 'right' }) {
  return (
    <div class={`tire-pill tire-pill--${side} tire-pill--${item.tone}`}>
      <span class="tire-pill__pos">{item.corner.toUpperCase()}</span>
      <span class="tire-pill__val num">
        {item.pressureBar !== null ? formatNumber(item.pressureBar, undefined, 2) : MISSING}
      </span>
      <span class="tire-pill__unit">bar</span>
    </div>
  );
}

/**
 * Top-down car silhouette diagram with all four TPMS pressure readouts.
 * Color-codes each corner against soft/hard TPMS warnings and the user's cold pressure threshold.
 */
export function TireDiagram({ tires, lowThresholdBar }: { tires: TireStatus; lowThresholdBar: number }) {
  const evaluated = evaluateTires(tires, lowThresholdBar);
  const byCorner = Object.fromEntries(evaluated.map((e) => [e.corner, e])) as Record<Corner, CornerEval>;

  const wheelColor = (tone: TireTone) => {
    if (tone === 'danger') return 'var(--danger)';
    if (tone === 'warn') return 'var(--warn)';
    if (tone === 'ok') return 'var(--ok)';
    return 'var(--muted)';
  };

  return (
    <div class="tire-diagram">
      <div class="tire-diagram__col tire-diagram__col--left">
        <TirePill item={byCorner.fl} side="left" />
        <TirePill item={byCorner.rl} side="left" />
      </div>

      <svg class="tire-diagram__car" viewBox="0 0 110 200" width="96" height="174" aria-hidden="true">
        {/* Wheels */}
        <rect x="8" y="34" width="10" height="30" rx="4" fill={wheelColor(byCorner.fl.tone)} />
        <rect x="92" y="34" width="10" height="30" rx="4" fill={wheelColor(byCorner.fr.tone)} />
        <rect x="8" y="136" width="10" height="30" rx="4" fill={wheelColor(byCorner.rl.tone)} />
        <rect x="92" y="136" width="10" height="30" rx="4" fill={wheelColor(byCorner.rr.tone)} />

        {/* Body silhouette (top-down Model Y proportions) */}
        <path
          d="M 28 18 C 36 8, 74 8, 82 18 L 88 38 C 91 58, 91 142, 88 162 L 82 182 C 74 191, 36 191, 28 182 L 22 162 C 19 142, 19 58, 22 38 Z"
          class="tire-diagram__body"
        />
        {/* Windshield */}
        <path d="M 32 52 Q 55 44 78 52 L 74 74 Q 55 70 36 74 Z" class="tire-diagram__glass" />
        {/* Glass roof */}
        <rect x="35" y="79" width="40" height="50" rx="10" class="tire-diagram__roof" />
        {/* Rear glass */}
        <path d="M 36 135 Q 55 138 74 135 L 77 156 Q 55 162 33 156 Z" class="tire-diagram__glass" />
      </svg>

      <div class="tire-diagram__col tire-diagram__col--right">
        <TirePill item={byCorner.fr} side="right" />
        <TirePill item={byCorner.rr} side="right" />
      </div>
    </div>
  );
}
