import { alertLabel } from '../../shared/alerts.ts';
import type { LanguagePref, LocaleId } from '../../shared/i18n/locales.ts';
import { resolvePushLocale } from '../../shared/i18n/locales.ts';
import type { MessageKey, MessageVars } from '../../shared/i18n/runtime.ts';
import { t } from '../../shared/i18n/runtime.ts';
import type { PushPayload } from '../../shared/notifications.ts';
import type { Corner } from '../../shared/signals.ts';

const TIRE_KEYS: Record<Corner, MessageKey> = {
  fl: 'tires.frontLeft',
  fr: 'tires.frontRight',
  rl: 'tires.rearLeft',
  rr: 'tires.rearRight',
};

const WINDOW_KEYS: Record<'fd' | 'fp' | 'rd' | 'rp', MessageKey> = {
  fd: 'push.windowFd',
  fp: 'push.windowFp',
  rd: 'push.windowRd',
  rp: 'push.windowRp',
};

export interface PushI18n {
  titleKey: MessageKey;
  titleVars?: MessageVars;
  bodyKey: MessageKey;
  bodyVars?: MessageVars;
  /** When set, the body is the localized (or humanized) vehicle alert name. */
  alertName?: string;
  /** Localized name list interpolated into `names` or `list` body vars at send time. */
  nameList?: { kind: 'tire'; ids: readonly Corner[] } | { kind: 'window'; ids: readonly ('fd' | 'fp' | 'rd' | 'rp')[] };
}

function namesFor(list: NonNullable<PushI18n['nameList']>, locale: LocaleId): string {
  if (list.kind === 'tire') {
    return list.ids.map((id) => t(TIRE_KEYS[id], undefined, locale)).join(', ');
  }
  return list.ids.map((id) => t(WINDOW_KEYS[id], undefined, locale)).join(', ');
}

export function localizePushPayload(base: PushPayload, i18n: PushI18n | undefined, locale: LocaleId): PushPayload {
  if (!i18n) return base;
  const bodyVars: MessageVars = { ...(i18n.bodyVars ?? {}) };
  if (i18n.nameList) {
    const names = namesFor(i18n.nameList, locale);
    if (i18n.nameList.kind === 'tire') bodyVars.names = names;
    else bodyVars.list = names;
  }
  return {
    title: t(i18n.titleKey, i18n.titleVars, locale),
    body: i18n.alertName !== undefined ? alertLabel(i18n.alertName, locale) : t(i18n.bodyKey, bodyVars, locale),
    url: base.url,
    tag: base.tag,
  };
}

export function payloadForSubscription(
  base: PushPayload,
  i18n: PushI18n | undefined,
  pref: LanguagePref,
  subscriptionLocale?: string | null,
): PushPayload {
  return localizePushPayload(base, i18n, resolvePushLocale(pref, subscriptionLocale));
}
