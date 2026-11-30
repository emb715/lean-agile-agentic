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
// Who is asking. `pains` holds pain ids, not pillar ids: a role narrows the question list, and the questions
// are what narrow the page. See the header of roles.yaml for why the indirection is the point.
export interface Role { id: string; label: string; who: string; pains: string[] }
export interface Tour { id: string; time: string; name: string; desc: string; cta: string; stops: string[] }
export interface ChecklistItem { id: string; tier: number; label: string; pillar: string }
export interface Checklist { storageKey: string; sample: string[]; tiers: string[]; items: ChecklistItem[] }
export interface Theme { name: string; pillars: string[] }
export interface Principle { title: string; text: string; drivers: { id: string; label: string }[] }
export interface Principles { eyebrow: string; title: string; intro: string; rules: Principle[] }
// No `label`: a row is named by its pillar's own `short`, looked up by `id`. It used to carry a label of its
// own and 16 of the 26 had drifted from the pillar they name ("Issue workflow" for "Issues to roadmap"), in two
// languages. One name per pillar, in one place, is the only shape that cannot drift.
export interface GlanceRow { id: string; lives: string; enforced: string; prevents: string }
export interface Glance { eyebrow: string; title: string; intro: string; rows: GlanceRow[]; footnote: string }
export interface Adoption { eyebrow: string; title: string; blurb: string; intro: string }
export interface SourceEntry { title: string; url: string; publisher: string; use: string; citedIn: { id: string; label: string }[] }
export interface SourceGroup { id: string; title: string; entries: SourceEntry[] }
export interface Sources { intro: string; groups: SourceGroup[]; noteTitle: string; note: string[] }
export interface WalkStep { label: string; desc: string; code: string; blocked: boolean }

/** The trunk detail's drift timeline. `slices` are [first day, merge day] pairs; see the yaml's header. */
export interface DriftLane { id: string; label: string; branch: string; slices: [number, number][]; open: string; done: string; flag?: string }
/** `per` is keyed by lane id; the release row leaves the release lane's cell to the chosen release mode. */
export interface DriftRow { id: string; kind: 'bar' | 'text'; label: string; unit?: string; per?: Record<string, string> }
export interface DriftMode { id: string; label: string; row: string; note: string; lane?: string; cut?: number; fixes?: number[] }
export interface DriftData {
  days: number; start: number; mainPerDay: number; linesPerDay: number;
  lanes: DriftLane[]; readout: DriftRow[];
  release: { label: string; on: string; modes: DriftMode[] };
}
/** The trunk detail's flag clock. `gate` is flag-expiry.sh's own output and stays English in every locale. */
export interface FlagEntry { id: string; type: string; typeLabel: string; owner: string; expires?: string }
export interface FlagData {
  today: string; maxDays: number; cols: string[]; flags: FlagEntry[];
  gate: { file: string; pass: string; fail: string; line: string; noDate: string };
}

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
/** The Overview home: the guide's short version. Shares its hero copy vocabulary with MethodData. */
export interface OverviewData {
  title: string; description: string;
  hero: {
    eyebrow: string; title: string; lede: string;
    /** `break` splits the last item's `k` into the result's two painted lines: it is the first line's
     *  text and must be a leading slice of `k` that leaves something behind. The renderer throws
     *  otherwise, so the copy is never retyped and the accessible name stays the whole string. */
    equation: { k: string; t: string; v: string; break?: string }[];
    /** `at` is the id the CTA opens inside the view, appended to the href as a fragment by the page's
     *  `sw()` helper. Optional: without it the CTA lands on the view's own top.
     *  No look sub-path: every CTA opens a view's own top-level route, which is what keeps this shape —
     *  and the hero that reads it — independent of the look sub-paths under /story/.
     *  `note` is the one quiet line the row carries BENEATH itself, not inside the chip that declares it:
     *  the first entry to carry one supplies it, so the copy lives next to the view it qualifies.
     *  No hinge label either: the row's two tiers are two centred lines, so the break carries the
     *  demotion and a mono "Or" beside the specimens was a third thing to read on their line.
     *  `as` is both the tier and the drawing: an entry that carries one is a way IN (line one, drawn as it
     *  says), and an entry without one is a specimen chip (line two). The tiering used to be a count in the
     *  renderer, which is a number the template and the content had to keep agreeing on. */
    ctas: { t: string; view: 'method' | 'plain' | 'guide' | 'story'; at?: string; note?: string; as?: 'sticker' | 'drawn' | 'link' }[];
  };
  seats: { label: string; note: string; items: { k: string; v: string }[] };
  gains: { eyebrow: string; title: string; intro: string; note: string; items: { big: string; line: string; pillars: string[] }[] };
  how: {
    /** Not painted: the carousel's visually hidden h2, so the region has a name in the heading outline. */
    title: string;
    /** `id` is the merge key, not rendered copy: mergeLocale above matches object arrays by `id` when one is
     *  present, so a future content/es/data/overview.yaml can re-caption a single slide without restating
     *  the other four in order. No template reads it; a dead-code sweep should leave it alone. */
    /** `embed` replaces the PNG with the live view in an iframe — same frame, same mat, but rendered rather
     *  than photographed, so it cannot go stale the way a screenshot does. `img` stays: it is the slide's
     *  authored still, and dropping `embed` is how a slide goes back to being one.
     *  `at` is the fragment that puts the embedded view in the state the caption describes. `look` is the
     *  Story's costume, and the only place on this page a look sub-path is addressed: a frame is a picture
     *  OF a view, not a link into one. The two are never both set — a look has no doors to deep-link into. */
    slides: { id: string; img: string; alt: string; caption: string; embed?: { view: 'guide' | 'story' | 'plain'; at?: string; look?: 'newspaper' | 'comic' }; cta: { t: string; view: 'guide' | 'story' | 'plain' } }[];
  };
  /** No eyebrow: the band's title IS "Go deeper", so a label above it repeated the heading word for word. */
  deeper: { title: string; text: string; links: { view: 'method' | 'guide' | 'plain' | 'story'; t: string; v: string }[] };
}
/** A comic panel's prose. `notes` are the labels drawn into the scene; the panel component names the keys it reads,
 *  so a key a panel does not read is dead copy and a key it reads but the yaml lacks is a blank label. */
export interface PanelCopy { id: string; caption: string; bubbles: string[]; notes: Record<string, string | string[]> }
export interface CoverCopy { kicker: string; titleA: string; titleB: string; starring: string; tag: string }
/** The agent's shell and the three teammates, one palette per cast member, in story.yaml's cast order. */
export interface CastPalette { bot: string; one: string; two: string; three: string }
export interface Panels { casts: CastPalette[]; cover: CoverCopy; chapters: PanelCopy[] }

/** The palette as the custom properties the panels read. Written server-side for the first cast member and rewritten on
 *  the element by the cast switcher, so a repaint is four property writes rather than a re-render. */
export const castVars = (p: CastPalette) => `--cp-bot:${p.bot};--cp-one:${p.one};--cp-two:${p.two};--cp-three:${p.three}`;

/** A play: several pillars, one argument (content/data/plays.yaml). The lookups compare two lanes step by step;
 *  `got` is the illustrative count of the four links recovered so far, and the page labels the whole thing invented. */
export interface PlayLookup { out: string; says: string; got: number }
export interface Play {
  id: string; title: string; description: string; eyebrow: string; big: string; swipe: string; lede: string; pillars: string[]; note: string;
  question: { eyebrow: string; title: string; intro: string; recovered: string; lanes: { id: 'before' | 'after'; label: string }[];
    steps: { id: string; label: string; before: PlayLookup; after: PlayLookup }[] };
  chain: { eyebrow: string; title: string; without: string; links: { pillar: string; b: string; s: string; without: string }[] };
  gains: { eyebrow: string; cols: { id: string; label: string; items: string[] }[] };
  test: { eyebrow: string; big: string; swipe: string; line: string };
  more: string;
  /** Speaker notes per section, shown only while presenting. */
  speaker: { hero: string; question: string; chain: string; gains: string; test: string };
}
export const loadPlays = (locale: Locale = 'en') => read<{ plays: Play[] }>('plays.yaml', locale).plays;
export const loadPanels = (locale: Locale = 'en') => read<Panels>('panels.yaml', locale);
export const loadOverview = (locale: Locale = 'en') => read<OverviewData>('overview.yaml', locale);
export const loadMethod = (locale: Locale = 'en') => read<MethodData>('method.yaml', locale);
export const loadStory = (locale: Locale = 'en') => read<StoryData>('story.yaml', locale);
export const loadGuide = (locale: Locale = 'en') => read<GuideCopy>('guide.yaml', locale);
export const loadSite = (locale: Locale = 'en') => read<SiteData>('site.yaml', locale);
export const loadPains = (locale: Locale = 'en') => read<Pain[]>('pains.yaml', locale);
export const loadRoles = (locale: Locale = 'en') => read<Role[]>('roles.yaml', locale);
export const loadTours = (locale: Locale = 'en') => read<Tour[]>('tours.yaml', locale);
export const loadChecklist = (locale: Locale = 'en') => read<Checklist>('checklist.yaml', locale);
export const loadThemes = (locale: Locale = 'en') => read<Theme[]>('themes.yaml', locale);
export const loadPrinciples = (locale: Locale = 'en') => read<Principles>('principles.yaml', locale);
export const loadGlance = (locale: Locale = 'en') => read<Glance>('glance.yaml', locale);
export const loadAdoption = (locale: Locale = 'en') => read<Adoption>('adoption.yaml', locale);
export const loadSources = (locale: Locale = 'en') => read<Sources>('sources.yaml', locale);
export const loadHookWalkthrough = (locale: Locale = 'en') => read<WalkStep[]>('hook-walkthrough.yaml', locale);
export const loadDrift = (locale: Locale = 'en') => read<DriftData>('trunk-drift.yaml', locale);
export const loadFlagClock = (locale: Locale = 'en') => read<FlagData>('flag-clock.yaml', locale);

/** Frontmatter strings (rule, why, glance cells…) hold inline markdown. */
export const inlineMd = (s: string): string => marked.parseInline(s, { async: false }) as string;
export const plainText = (s: string): string => s.replace(/`([^`]*)`/g, '$1').replace(/\*\*?([^*]+)\*\*?/g, '$1').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
