import type { MessageKey } from '../../shared/i18n/runtime.ts';
import type { PlaceIcon as PlaceIconKind } from '../../shared/places.ts';

export const PLACE_ICON_LABEL_KEY: Record<PlaceIconKind, MessageKey> = {
  home: 'places.iconHome',
  work: 'places.iconWork',
  school: 'places.iconSchool',
  shop: 'places.iconShop',
  charger: 'places.iconCharger',
  star: 'places.iconStar',
  pin: 'places.iconPin',
};

/** Crisp inline SVG icon for each fixed place icon id (zero external assets, CSP-safe). */
export function PlaceIcon({
  icon,
  size = 16,
  className = '',
}: {
  icon: PlaceIconKind;
  size?: number;
  className?: string;
}) {
  const cls = className ? `place-icon ${className}` : 'place-icon';

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      class={cls}
      aria-hidden="true"
    >
      {icon === 'home' && (
        <>
          <path d="M3 10.5 12 3l9 7.5" />
          <path d="M5 9.5V20a1 1 0 0 0 1 1h4v-6h4v6h4a1 1 0 0 0 1-1V9.5" />
        </>
      )}
      {icon === 'work' && (
        <>
          <rect x="3" y="7" width="18" height="13" rx="2" />
          <path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
          <path d="M3 13h18" />
        </>
      )}
      {icon === 'school' && (
        <>
          <path d="M2 10 12 5l10 5-10 5-10-5Z" />
          <path d="M6 12v5c0 1.5 2.7 3 6 3s6-1.5 6-3v-5" />
        </>
      )}
      {icon === 'shop' && (
        <>
          <path d="M6 8h12l-1 12H7L6 8Z" />
          <path d="M9 8V6a3 3 0 0 1 6 0v2" />
        </>
      )}
      {icon === 'charger' && <polygon points="13 2 4 14 11 14 10 22 20 10 13 10 13 2" />}
      {icon === 'star' && (
        <polygon points="12 3 14.9 8.9 21.4 9.8 16.7 14.4 17.8 20.8 12 17.8 6.2 20.8 7.3 14.4 2.6 9.8 9.1 8.9 12 3" />
      )}
      {icon === 'pin' && (
        <>
          <path d="M12 21s-6.5-5.8-6.5-11a6.5 6.5 0 1 1 13 0c0 5.2-6.5 11-6.5 11Z" />
          <circle cx="12" cy="10" r="2.2" />
        </>
      )}
    </svg>
  );
}
