import { de } from './de.ts';
import type { Messages } from './en.ts';
import { en } from './en.ts';
import { es } from './es.ts';
import { fr } from './fr.ts';
import { it } from './it.ts';
import type { LocaleId } from './locales.ts';
import { nl } from './nl.ts';
import { pl } from './pl.ts';
import { pt } from './pt.ts';

export const catalogs: Record<LocaleId, Messages> = { en, fr, es, de, it, pt, nl, pl };
