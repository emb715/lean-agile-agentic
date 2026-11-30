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
export type View = 'overview' | 'method' | 'plain' | 'guide' | 'story';
/** Overview is the home, the short version; the other four read the pillars or the method.
 *  THE ORDER IS THE NAV ORDER, and this is its one home: every view's header maps over this array, so the
 *  five switchers cannot disagree and reordering them is this line. It reads as a descent from shortest to
 *  longest commitment -- the overview, the method on one page, the annotated read, the story -- with Plain
 *  last because it is the reference you go to knowing what you want, not a view you are invited into. */
export const VIEWS: View[] = ['overview', 'method', 'guide', 'story', 'plain'];
export const viewHref = (locale: Locale, view: View) => `${prefix(locale)}/${view}/`;
export const methodHref = (locale: Locale) => viewHref(locale, 'method');
/** A play is not a view: it is one argument across several pillars, linked from those pillars, with no place in the view switch. */
export const playHref = (locale: Locale, id: string) => `${prefix(locale)}/plays/${id}/`;
export const playsHref = (locale: Locale) => `${prefix(locale)}/plays/`;
/** The Story is one text in three looks. Each look has an address, so a look can be linked and shared; the toggle in the
 *  page swaps the look in place and rewrites the address to match, which is why the two can never disagree. */
export type Look = 'night' | 'newspaper' | 'comic';
export const LOOKS: Look[] = ['night', 'newspaper', 'comic'];
/** Night desk is the Story's own address: it is the default, and /story/night/ would be a second name for one page. */
export const lookHref = (locale: Locale, look: Look) => look === 'night' ? viewHref(locale, 'story') : `${viewHref(locale, 'story')}${look}/`;
/** The comic cut: the panels on their own, without the pillars. */
export const panelsHref = (locale: Locale) => `${viewHref(locale, 'story')}panels/`;
