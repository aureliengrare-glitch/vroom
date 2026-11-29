/** Shared placeholder mark: a simple gauge on a dark tile. Not a third-party logo. */
export function AppMark({ size = 48 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" fill="none" aria-hidden="true">
      <rect width="64" height="64" rx="16" fill="#15181d" />
      <path d="M14 40 A18 18 0 0 1 50 40" stroke="#2ec4b6" stroke-width="5" stroke-linecap="round" fill="none" />
      <circle cx="32" cy="40" r="3.5" fill="#e8eaed" />
      <line x1="32" y1="40" x2="42" y2="28" stroke="#e8eaed" stroke-width="3" stroke-linecap="round" />
    </svg>
  );
}
