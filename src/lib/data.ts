import fs from 'node:fs';
import path from 'node:path';
import * as yaml from 'js-yaml';
import { marked } from 'marked';

import type { Locale } from '../i18n';

const dataFile = (f: string, locale: Locale) => path.resolve(locale === 'en' ? 'content/data' : `content/${locale}/data`, f);

/** Lay a (possibly partial) translation over the English original. Only keys English has are kept; arrays of objects with an `id`
 *  merge by id, other arrays by position; a missing or null value falls back to English. */
export function mergeLocale<T>(base: T, over: unknown): T {
  if (over === undefined || over === null) return base;
  if (Array.isArray(base)) {
    const o = Array.isArray(over) ? over : [];
    const byId = base.length > 0 && typeof base[0] === 'object' && base[0] !== null && 'id' in (base[0] as object);
    return base.map((b, i) => mergeLocale(b, byId ? o.find((x) => x && (x as { id?: unknown }).id === (b as { id?: unknown }).id) : o[i])) as T;
  }
  if (typeof base === 'object' && base !== null) {
    const o = typeof over === 'object' ? (over as Record<string, unknown>) : {};
    return Object.fromEntries(Object.entries(base).map(([k, v]) => [k, mergeLocale(v, o[k])])) as T;
  }
  return over as T;
}

/** Is there a Spanish (or other) overlay for this data file? Used to mark regions that are still English. */
export const isTranslated = (f: string, locale: Locale) => locale === 'en' || fs.existsSync(dataFile(f, locale));
const read = <T>(f: string, locale: Locale = 'en'): T => {
  const en = yaml.load(fs.readFileSync(dataFile(f, 'en'), 'utf8')) as T;
  return locale !== 'en' && fs.existsSync(dataFile(f, locale)) ? mergeLocale(en, yaml.load(fs.readFileSync(dataFile(f, locale), 'utf8'))) : en;
};

export interface Tier { id: number; eyebrow: string; title: string; blurb: string; label: string }
export interface SiteData {
  eyebrow: string; title: string; lede: string;
  stats: { k: string; v: string }[];
  start: { eyebrow: string; title: string; pencil: string };
  tiers: Tier[];
  footer: { title: string; text: string };
}
export interface Pain { id: string; label: string; pillars: string[]; views?: ('plain' | 'guide')[]; guidePillars?: string[] }
export interface Tour { id: string; time: string; name: string; desc: string; cta: string; stops: string[] }
export interface ChecklistItem { id: string; tier: number; label: string; pillar: string }
export interface Checklist { storageKey: string; sample: string[]; tiers: string[]; items: ChecklistItem[] }
export interface Theme { name: string; pillars: string[] }
export interface Principle { title: string; text: string; drivers: { id: string; label: string }[] }
export interface Principles { eyebrow: string; title: string; intro: string; rules: Principle[] }
export interface GlanceRow { id: string; label: string; lives: string; enforced: string; prevents: string }
export interface Glance { eyebrow: string; title: string; intro: string; rows: GlanceRow[]; footnote: string }
export interface Adoption { eyebrow: string; title: string; blurb: string; intro: string }
export interface SourceEntry { title: string; url: string; publisher: string; use: string; citedIn: { id: string; label: string }[] }
export interface SourceGroup { id: string; title: string; entries: SourceEntry[] }
export interface Sources { intro: string; groups: SourceGroup[]; noteTitle: string; note: string[] }
export interface WalkStep { label: string; desc: string; code: string; blocked: boolean }

export interface GuideCopy {
  eyebrow: string; title: string; lede: string; pencilDoors: string;
  doors: { id: string; kind: string; label: string; hint: string }[];
  panels: Record<'pain' | 'browse' | 'guided', string>;
  bands: { title: string; blurb: string; pencil: string }[];
  footer: { kicker: string; text: string; pencil: string };
}
export interface StoryChapter { id: string; zone: string; lens: string; title: string; scene: string; pillars: string[]; also?: string[] }
export interface StoryData {
  intro: { eyebrow: string; title: string; lede: string; note: string; lensesTitle: string; lensesNote: string; lenses: { id: string; name: string; text: string }[] };
  cast: { team: string; agent: string }[];
  zones: { id: string; name: string; brief: string }[];
  chapters: StoryChapter[];
  end: { title: string; text: string };
}
type Who = 'human' | 'agent' | 'gate';
/** The method on one page. Pillar ids link into the Guide. */
export interface MethodData {
  title: string; description: string;
  hero: { eyebrow: string; title: string; lede: string; equation: { k: string; t: string; v: string }[]; jump: [string, string][] };
  shift: { eyebrow: string; title: string; intro: string; items: { t: string; v: string; pillars: string[] }[]; callout: string };
  translate: { eyebrow: string; title: string; intro: string; cols: string[]; rows: { idea: string; means: string; pillars: string[] }[] };
  homes: {
    eyebrow: string; title: string; intro: string;
    cards: { id: string; k: string; t: string; holds: string[]; why: string; pillars: string[] }[];
    keepout: { title: string; items: { no: string; yes: string; pillar: string }[] };
    filing: { title: string; items: string[]; note: string };
    thread: { title: string; items: { q: string; a: string }[]; note: string };
  };
  flow: { eyebrow: string; title: string; intro: string; legend: Record<Who, string>; steps: { who: Who; t: string; v: string; pillars: string[] }[] };
  visibility: {
    eyebrow: string; title: string; intro: string; cols: string[]; rows: { q: string; a: string; pillar: string }[];
    board: { title: string; note: string; states: { t: string; v: string; who: Who }[] };
  };
  speed: { eyebrow: string; title: string; items: { t: string; v: string; pillars: string[] }[] };
  principles: { eyebrow: string; title: string };
  adopt: { eyebrow: string; title: string; intro: string };
  more: { title: string; text: string; links: { view: 'plain' | 'guide' | 'story'; t: string; v: string }[] };
}
export const loadMethod = (locale: Locale = 'en') => read<MethodData>('method.yaml', locale);
export const loadStory = (locale: Locale = 'en') => read<StoryData>('story.yaml', locale);
export const loadGuide = (locale: Locale = 'en') => read<GuideCopy>('guide.yaml', locale);
export const loadSite = (locale: Locale = 'en') => read<SiteData>('site.yaml', locale);
export const loadPains = (locale: Locale = 'en') => read<Pain[]>('pains.yaml', locale);
export const loadTours = (locale: Locale = 'en') => read<Tour[]>('tours.yaml', locale);
export const loadChecklist = (locale: Locale = 'en') => read<Checklist>('checklist.yaml', locale);
export const loadThemes = (locale: Locale = 'en') => read<Theme[]>('themes.yaml', locale);
export const loadPrinciples = (locale: Locale = 'en') => read<Principles>('principles.yaml', locale);
export const loadGlance = (locale: Locale = 'en') => read<Glance>('glance.yaml', locale);
export const loadAdoption = (locale: Locale = 'en') => read<Adoption>('adoption.yaml', locale);
export const loadSources = (locale: Locale = 'en') => read<Sources>('sources.yaml', locale);
export const loadHookWalkthrough = (locale: Locale = 'en') => read<WalkStep[]>('hook-walkthrough.yaml', locale);

/** Frontmatter strings (rule, why, glance cells…) hold inline markdown. */
export const inlineMd = (s: string): string => marked.parseInline(s, { async: false }) as string;
export const plainText = (s: string): string => s.replace(/`([^`]*)`/g, '$1').replace(/\*\*?([^*]+)\*\*?/g, '$1').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
