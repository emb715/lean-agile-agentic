import { getCollection, render } from 'astro:content';
import type { CollectionEntry } from 'astro:content';
import { loadGuide, loadSite, loadPains, loadRoles, loadTours, loadChecklist, loadThemes, loadPrinciples, loadGlance, loadAdoption, loadSources, loadStory, loadPanels, plainText, mergeLocale } from './data';
import type { Locale } from '../i18n';

export type Pillar = CollectionEntry<'pillars'> & { untranslated?: boolean };

/** Lay a Spanish entry over its English one: translated fields and body win, everything else is English. Untranslated stays English and is flagged. */
function localize<E extends { id: string; data: unknown }>(en: E, over: { data: unknown } | undefined) {
  if (!over) return { ...en, untranslated: true } as E & { untranslated: boolean };
  return { ...over, data: mergeLocale(en.data, over.data) } as unknown as E & { untranslated: boolean };
}

/** Everything a renderer needs, loaded once. Both renderers consume this; neither reads content files itself. */
export async function loadAll(locale: Locale = 'en') {
  const es = locale !== 'en';
  const pick = async <N extends 'pillars' | 'details' | 'pages'>(en: N, over: `${N}Es`) => {
    const base = await getCollection(en);
    if (!es) return base.map((e) => ({ ...e, untranslated: false }));
    const o = new Map((await getCollection(over)).map((e) => [e.id, e]));
    return base.map((e) => localize(e, o.get(e.id)));
  };
  const pillars = (await pick('pillars', 'pillarsEs')).sort((a, b) => a.data.order - b.data.order) as Pillar[];
  const details = new Map((await pick('details', 'detailsEs')).map((d) => [d.id, d]));
  const pages = new Map((await pick('pages', 'pagesEs')).map((p) => [p.id, p]));
  const site = loadSite(locale);
  const byTier = site.tiers.map((t) => ({ tier: t, pillars: pillars.filter((p) => p.data.tier === t.id) }));
  return {
    locale, site, guide: loadGuide(locale), pillars, details, pages, byTier,
    pains: loadPains(locale), roles: loadRoles(locale), tours: loadTours(locale), checklist: loadChecklist(locale), themes: loadThemes(locale),
    principles: loadPrinciples(locale), glance: loadGlance(locale), adoption: loadAdoption(locale), sources: loadSources(locale), story: loadStory(locale),
    panels: loadPanels(locale),
    render,
  };
}
export type Site = Awaited<ReturnType<typeof loadAll>>;

export interface OutlineItem { kind: 'section' | 'template'; id: string; label: string }
/** Render a detail entry and return its content plus the outline the rehype plugin recorded. */
export async function renderDetail(entry: CollectionEntry<'details'>) {
  const { Content, remarkPluginFrontmatter } = await render(entry);
  return { Content, outline: (remarkPluginFrontmatter?.outline ?? []) as OutlineItem[] };
}

/** The tiny per-pillar record client scripts need (peek, tours, ranking). */
export function clientIndex(pillars: Pillar[], tierNames: string[]) {
  return Object.fromEntries(pillars.map((p) => [p.id, {
    id: p.id,
    num: p.data.n !== undefined ? String(p.data.n).padStart(2, '0') : p.data.badge ?? '',
    name: p.data.name, short: p.data.short, blurb: p.data.blurb, tier: p.data.tier, tierName: tierNames[p.data.tier] ?? '',
    rule: plainText(p.data.rule), srcs: p.data.sources.length,
  }]));
}
