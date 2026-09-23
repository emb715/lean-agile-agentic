import { en, type UI } from './en';
import { es } from './es';
export { fmt, plural } from './format';
export type { UI };

export type Locale = 'en' | 'es';
export const LOCALES: Locale[] = ['en', 'es'];
export const DEFAULT_LOCALE: Locale = 'en';
const dict: Record<Locale, UI> = { en, es };

export const ui = (locale: Locale = DEFAULT_LOCALE): UI => dict[locale];
/** Where the site is mounted: '' at a domain root, '/repo' on a GitHub project site (astro build --base /repo). */
export const BASE = import.meta.env.BASE_URL.replace(/\/$/, '');
/** English is unprefixed (/plain/), every other locale lives under its code (/es/plain/); both under the base. */
export const prefix = (locale: Locale) => BASE + (locale === DEFAULT_LOCALE ? '' : `/${locale}`);
export type View = 'method' | 'plain' | 'guide' | 'story';
/** Method is the one-page map of the method and the default view; the other three read the 26 pillars. */
export const VIEWS: View[] = ['method', 'plain', 'guide', 'story'];
export const viewHref = (locale: Locale, view: View) => `${prefix(locale)}/${view}/`;
export const methodHref = (locale: Locale) => viewHref(locale, 'method');
