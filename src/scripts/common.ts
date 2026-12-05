// Behaviours shared by both renderers. Everything is progressive enhancement: the page is complete without it.
import type { WalkStep, DriftData, FlagData } from '../lib/data';
import { driftAt, driftStat, flagsAt, flagLife, flagRemaining, flagOutput } from '../lib/logic';
import { fmt } from '../i18n/format';

export const readData = <T,>(): T => JSON.parse(document.getElementById('site-data')!.textContent!);
export const $$ = <T extends Element = HTMLElement>(sel: string, root: ParentNode = document) => [...root.querySelectorAll<T>(sel)];
export const $1 = <T extends Element = HTMLElement>(sel: string, root: ParentNode = document) => root.querySelector<T>(sel);
/** The interface strings for this page's locale, written into the page by the renderer. */
export const uiStrings = () => readData<{ ui: Record<string, string> }>().ui;
export const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** FRAMED — this page is somebody's picture, so it may move itself but it may not move them.
 *  The Overview embeds whole views as live slides, and Chrome treats a programmatic scroll inside a
 *  subframe as a request to reveal that scroll in every ancestor: the Guide walking to its own doors
 *  walked the READER's Overview 995px down into the carousel, smoothly, on load — a page that scrolls
 *  itself because of a decoration three screens below. Writing scrollTop moves this document and nothing
 *  above it. Declared here rather than in the embedding page because it is a property of being framed, not
 *  of being embedded by that one page, and because it has to be in force before any view's own script
 *  runs — the embedder cannot reach in early enough, and every view imports this module.
 *  Element-level scrollers (the sheet's chip rail, the Story's zone strip) are left alone: they scroll a
 *  box inside the page, which is not a scroll of the page. */
if (window.top !== window.self) {
  const doc = document.documentElement;
  window.scrollTo = ((o?: number | ScrollToOptions, y?: number) => { doc.scrollTop = (typeof o === 'object' ? (o?.top ?? doc.scrollTop) : y) ?? 0; }) as typeof window.scrollTo;
}

/** Light/dark switch: buttons with data-theme-set. The choice is remembered per browser (see lib/theme.ts). */
export function initTheme() {
  const html = document.documentElement;
  const press = () => $$('[data-theme-set]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.themeSet === html.dataset.theme)));
  $$('[data-theme-set]').forEach((b) => b.addEventListener('click', () => {
    html.dataset.theme = b.dataset.themeSet;
    try { localStorage.setItem('lean-agentic-theme', b.dataset.themeSet!); } catch { /* storage may be blocked */ }
    press();
  }));
  press();
}

// ---------------------------------------------------------------- ANALYTICS
// FIVE EVENTS, and they are chosen to answer two questions: which way IN readers take, and whether anyone
// finishes what they started. Everything else this site could count (how a carousel was paged, how far a
// page scrolled) describes the furniture, not the reader.
//   way_in        a reader leaves this view for another, from a CTA inside the content
//   view_switch   the same move, made from the header's view switcher -- a different intent, so a
//                 different event: one is "that offer worked", the other is "I am browsing the shelf".
//                 Mutually exclusive by construction, so one click is never counted twice.
//   tour_progress the guided tour reached a stop. The drop-off curve is the whole point of it.
//   pillar_open   a pillar's detail was opened -- which of the twenty-seven are actually read.
//   template_copy a copy button was pressed. The strongest intent signal the site has: somebody took
//                 something away to use.
// `view` and `locale` ride on every event, because every question above is asked per view.
/** No-op unless gtag is loaded, which is the whole fallback: the tag does not load inside the Overview's
 *  live slides, on localhost, or for a reader with JavaScript off or the tag blocked (see Document.astro).
 *  Nothing below checks for any of that twice. */
export function track(event: string, params: Record<string, string | number | undefined> = {}) {
  const g = (window as unknown as { gtag?: (...a: unknown[]) => void }).gtag;
  if (typeof g !== 'function') return;
  const html = document.documentElement;
  g('event', event, { view: html.dataset.view, locale: html.lang, ...params });
}

export function scrollToId(id: string, offset = 72) {
  const el = document.getElementById(id);
  if (!el) return;
  window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - offset, behavior: reduceMotion() ? 'auto' : 'smooth' });
}

export function initCopy() {
  document.addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLElement>('[data-copy]');
    if (!b) return;
    const pre = b.closest('figure')?.querySelector('pre');
    if (!pre) return;
    const U = uiStrings();
    // the id of the thing copied is the pillar it belongs to: a template is only interesting as "somebody
    // took the AGENTS.md skeleton away", never as "a button was pressed".
    track('template_copy', { id: b.closest('article[id]')?.id ?? b.closest('[id]')?.id ?? 'unknown' });
    const done = (ok: boolean) => { b.textContent = ok ? U.copied : U.copyFail; setTimeout(() => { b.textContent = U.copy; }, 1500); };
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(pre.textContent ?? '').then(() => done(true), () => done(false));
    else done(false);
  });
}

/** "Show all N lines" on long code cards. */
export function initMore() {
  document.addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLElement>('[data-more]');
    if (b) b.closest('figure')?.setAttribute('data-open', '1');
  });
}

export function initToggleAll(U = uiStrings(), label = [U.expandAll, U.collapseAll]) {
  const btn = $1<HTMLButtonElement>('[data-toggle-all]');
  if (!btn) return;
  let open = false;
  btn.addEventListener('click', () => {
    open = !open;
    $$<HTMLDetailsElement>('details[data-fold]').forEach((d) => { d.open = open; });
    $$('figure.code[data-long]').forEach((f) => { if (open) f.setAttribute('data-open', '1'); else f.removeAttribute('data-open'); });
    btn.textContent = open ? label[1] : label[0];
    btn.setAttribute('aria-pressed', String(open));
  });
}

export function initSpy(onChange: (id: string) => void, selector = 'article[id], section[id]', margin = '-12% 0px -72% 0px') {
  if (!('IntersectionObserver' in window)) return;
  const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) onChange((e.target as HTMLElement).id); }), { rootMargin: margin });
  $$(selector).forEach((el) => io.observe(el));
}

export function initWalk() {
  $$('[data-walk]').forEach((root) => {
    const steps: WalkStep[] = JSON.parse($1('[data-walk-data]', root)!.textContent!);
    let at = Number(root.dataset.at);
    const tabs = $$('[data-step]', root);
    const set = (i: number) => {
      at = Math.max(0, Math.min(steps.length - 1, i));
      const s = steps[at];
      $1('[data-walk-title]', root)!.textContent = s.label;
      $1('[data-walk-desc]', root)!.textContent = s.desc;
      $1('[data-walk-code]', root)!.textContent = s.code;
      $1('[data-walk-count]', root)!.textContent = fmt(uiStrings().walkStep, { n: at + 1, m: steps.length });
      tabs.forEach((t, k) => { t.classList.toggle('on', k === at); t.setAttribute('aria-selected', String(k === at)); });
      ($1('[data-walk-prev]', root) as HTMLButtonElement).disabled = at === 0;
      ($1('[data-walk-next]', root) as HTMLButtonElement).disabled = at === steps.length - 1;
    };
    tabs.forEach((t, i) => t.addEventListener('click', () => set(i)));
    $1('[data-walk-prev]', root)!.addEventListener('click', () => set(at - 1));
    $1('[data-walk-next]', root)!.addEventListener('click', () => set(at + 1));
    set(at);
  });
}

/** The trunk detail's drift timeline: the slider moves the fortnight, the buttons change the release model.
 *  Every number it writes comes from driftAt(), the same function the template called -- the script moves
 *  the day, it does not hold a second opinion about what a day looks like. */
export function initDrift() {
  $$('[data-drift]').forEach((root) => {
    const d: DriftData = JSON.parse($1('[data-drift-data]', root)!.textContent!);
    const slider = $1<HTMLInputElement>('[data-drift-day]', root)!;
    const play = $1<HTMLButtonElement>('[data-drift-play]', root)!;
    const scale = d.days * d.mainPerDay;
    let mode = d.release.modes[0];
    const paint = (day: number) => {
      root.dataset.day = String(day);
      $1('[data-drift-out]', root)!.textContent = fmt(uiStrings().driftDay, { n: day, m: d.days });
      d.lanes.forEach((l) => {
        const lane = $1(`[data-lane="${l.id}"]`, root)!;
        const m = l.id === d.release.on ? mode : undefined;
        const s = driftAt(d, l, day, m);
        lane.classList.toggle('with-release', !!m?.lane);
        (['main', 'branch', 'release'] as const).forEach((rail) => {
          const el = $1(`[data-rail="${rail}"]`, lane);
          if (el) [...el.children].forEach((c, i) => { c.className = s[rail][i]; });
        });
        const rl = $1('[data-rl-release]', lane);
        if (rl) rl.textContent = m?.lane ?? '';
        $1('[data-lane-stat]', lane)!.textContent = driftStat(l, s, document.documentElement.lang);
        const bar = $1<HTMLElement>(`[data-row="cost"] [data-cell="${l.id}"] [data-bar]`, root);
        if (bar) bar.style.width = `${Math.round((s.behind / scale) * 100)}%`;
        const behind = $1(`[data-row="cost"] [data-cell="${l.id}"] [data-behind]`, root);
        if (behind) behind.textContent = String(s.behind);
      });
      const answered = $1(`[data-row="release"] [data-cell="${d.release.on}"]`, root);
      if (answered) answered.textContent = mode.row;
      $1('[data-drift-note]', root)!.textContent = mode.note;
    };
    slider.addEventListener('input', () => paint(Number(slider.value)));
    $$<HTMLButtonElement>('[data-drift-mode]', root).forEach((b) => b.addEventListener('click', () => {
      mode = d.release.modes.find((m) => m.id === b.dataset.driftMode)!;
      $$('[data-drift-mode]', root).forEach((o) => { const on = o === b; o.classList.toggle('on', on); o.setAttribute('aria-pressed', String(on)); });
      paint(Number(slider.value));
    }));
    // The fortnight, played. A reader who asked for less motion gets the slider and no moving picture.
    if (reduceMotion()) play.hidden = true;
    else play.addEventListener('click', () => {
      play.disabled = true;
      let day = 0;
      const tick = setInterval(() => {
        day += 1;
        slider.value = String(day);
        paint(day);
        if (day >= d.days) { clearInterval(tick); play.disabled = false; }
      }, 420);
    });
    paint(Number(slider.value));
  });
}

/** The trunk detail's flag clock: move the date forward and the time-bomb gate goes red. */
export function initFlagClock() {
  $$('[data-flags]').forEach((root) => {
    const d: FlagData = JSON.parse($1('[data-flag-data]', root)!.textContent!);
    const slider = $1<HTMLInputElement>('[data-flag-day]', root)!;
    const paint = (off: number) => {
      const U = uiStrings();
      const s = flagsAt(d, off);
      root.dataset.off = String(off);
      $1('[data-flag-today]', root)!.textContent = fmt(U.flagToday, { date: s.today });
      s.rows.forEach((r) => {
        const tr = $1(`[data-flag="${r.id}"]`, root)!;
        tr.classList.toggle('over', r.expired);
        $1('[data-rem]', tr)!.textContent = flagRemaining(U, r);
        $1<HTMLElement>('[data-life]', tr)!.style.width = `${flagLife(r)}%`;
      });
      $1('[data-flag-out]', root)!.textContent = flagOutput(U, d, s.expired);
    };
    const go = (off: number) => { slider.value = String(Math.min(Number(slider.max), Math.max(0, off))); paint(Number(slider.value)); };
    slider.addEventListener('input', () => paint(Number(slider.value)));
    $1('[data-flag-jump]', root)!.addEventListener('click', () => go(Number(slider.value) + 30));
    $1('[data-flag-reset]', root)!.addEventListener('click', () => go(0));
    paint(Number(slider.value));
  });
}

/** Remember the last-used view and keep the reader's place when switching. */
export function initViewSwitch() {
  // #pillar means something in Plain and the Guide, not in the Story or the Method page: their links never carry a hash, and neither does a link into them
  const noHash = (v?: string) => v === 'overview' || v === 'story' || v === 'method';
  const inStory = noHash(document.documentElement.dataset.view);
  // The switcher is the one [data-switch] that lives in a <nav>: every view's header puts its five view
  // links in one, and no CTA in any view's content is inside a nav. That is what keeps way_in and
  // view_switch from both firing on a single click -- the two questions are different ("the offer worked"
  // vs "I am browsing the shelf"), so counting one click as both would answer neither.
  const place = (a: Element) => a.closest('.ov-cta') ? 'hero' : a.closest('.sl') ? 'carousel' : a.closest('#deeper, .ov-more') ? 'deeper' : 'content';
  // No `lean-agentic-view` write any more: the root opens the Overview whatever the reader read last (see
  // src/pages/index.astro), so the key had no reader left, and a value written for nobody is a value that
  // will be read again one day by accident.
  document.querySelectorAll<HTMLAnchorElement>('[data-switch]').forEach((a) => {
    a.addEventListener('click', () => a.closest('nav')
      ? track('view_switch', { to: a.dataset.switch })
      : track('way_in', { to: a.dataset.switch, place: place(a), label: (a.textContent ?? '').trim().slice(0, 60), at: a.getAttribute('href')?.split('#')[1] }));
    if (inStory || noHash(a.dataset.switch)) return;
    const sync = () => { const base = a.getAttribute('href')!.split('#')[0]; a.href = base + (location.hash || ''); };
    sync(); addEventListener('hashchange', sync);
  });
  // the language switch keeps the reader's place too, and remembers the choice
  document.querySelectorAll<HTMLAnchorElement>('[data-lang]').forEach((a) => {
    a.addEventListener('click', () => { try { localStorage.setItem('lean-agentic-lang', a.dataset.lang!); } catch { /* storage may be blocked */ } });
    const sync = () => { const base = a.getAttribute('href')!.split('#')[0]; a.href = base + (location.hash || ''); };
    sync(); addEventListener('hashchange', sync);
  });
}

// ---- the return trip from the Method page: a pillar chip opens the Guide, and a box in the Guide brings the reader back
// to the same scroll position. Per tab (sessionStorage): pending (chip clicked) -> active (shown in the Guide) -> back (on its way home).
type Trip = { y: number; state: 'pending' | 'active' | 'back' };
const TRIP = 'lean-agentic-method-return';
const readTrip = (): Trip | null => { try { return JSON.parse(sessionStorage.getItem(TRIP) ?? 'null'); } catch { return null; } };
const writeTrip = (t: Trip | null) => { try { if (t) sessionStorage.setItem(TRIP, JSON.stringify(t)); else sessionStorage.removeItem(TRIP); } catch { /* storage may be blocked */ } };

/** On the Method page: remember where the reader was when a chip took them away, and come back to it. */
export function initMethodReturn() {
  const t = readTrip();
  writeTrip(null);
  if (t?.state === 'back') {
    const go = () => { const html = document.documentElement; const was = html.style.scrollBehavior; html.style.scrollBehavior = 'auto'; scrollTo(0, t.y); html.style.scrollBehavior = was; };
    go(); addEventListener('load', go, { once: true });
  }
  document.addEventListener('click', (e) => {
    if ((e.target as Element).closest('a.pill')) writeTrip({ y: scrollY, state: 'pending' });
  });
}

/** In the Guide: show the way back while the reader is on a trip from the Method page; any other way out ends the trip. */
export function initBackToMethod() {
  const box = document.querySelector<HTMLAnchorElement>('[data-back-method]');
  const t = readTrip();
  if (!box || !t || t.state === 'back') { writeTrip(null); return; }
  writeTrip({ ...t, state: 'active' });
  box.hidden = false; document.documentElement.dataset.trip = '';
  box.addEventListener('click', () => writeTrip({ ...t, state: 'back' }));
  document.querySelectorAll('[data-switch], [data-lang]').forEach((a) => a.addEventListener('click', () => writeTrip(null)));
}
