// Behaviours shared by both renderers. Everything is progressive enhancement: the page is complete without it.
import type { WalkStep } from '../lib/data';
import { fmt } from '../i18n/format';

export const readData = <T,>(): T => JSON.parse(document.getElementById('site-data')!.textContent!);
export const $$ = <T extends Element = HTMLElement>(sel: string, root: ParentNode = document) => [...root.querySelectorAll<T>(sel)];
export const $1 = <T extends Element = HTMLElement>(sel: string, root: ParentNode = document) => root.querySelector<T>(sel);
/** The interface strings for this page's locale, written into the page by the renderer. */
export const uiStrings = () => readData<{ ui: Record<string, string> }>().ui;
export const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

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

/** Remember the last-used view and keep the reader's place when switching. */
export function initViewSwitch() {
  // #pillar means something in Plain and the Guide, not in the Story or the Method page: their links never carry a hash, and neither does a link into them
  const noHash = (v?: string) => v === 'story' || v === 'method';
  const inStory = noHash(document.documentElement.dataset.view);
  document.querySelectorAll<HTMLAnchorElement>('[data-switch]').forEach((a) => {
    a.addEventListener('click', () => { try { localStorage.setItem('lean-agentic-view', a.dataset.switch!); } catch { /* storage may be blocked */ } });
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
