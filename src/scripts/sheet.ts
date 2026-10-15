// The Guide's reading sheet: a wide, modal panel that adopts a pillar's detail content.
// The detail lives once in the page, inside its <details class="fold">, which stays as the no-JS fallback.
// Opening the sheet MOVES that content into the <dialog>; closing puts it back. Native <dialog> gives the focus
// trap, Esc and an inert page behind. Deep links: #gates/detail, or any anchor inside a detail (#gates-code-2).
import { $$, $1, reduceMotion, track } from './common';

export interface SheetHooks {
  info(id: string): { name: string; tierText: string };
  order(): string[];                                   // spread ids with a detail, in reading order
  isPillar(id: string): boolean;
  scrollToId(id: string, spot?: boolean): void;
  jump(from: string, to: string, quote: string): void; // leave a bookmark at `from`, go to `to`
}

export function initSheet(h: SheetHooks) {
  const dlg = $1<HTMLDialogElement>('[data-sheet-dialog]');
  const noop = { open() {}, isOpen: () => false, resolveHash: () => false };
  if (!dlg || typeof dlg.showModal !== 'function') return noop;
  const bodyEl = $1('[data-sheet-body]', dlg)!;
  const html = document.documentElement;
  const foldOf = (id: string) => document.querySelector<HTMLDetailsElement>(`#${CSS.escape(id)} details.fold`);
  const idOfFold = (d: Element) => d.closest('article')!.id;
  let cur: { id: string; origin: string; details: HTMLDetailsElement; fold: HTMLElement; io?: IntersectionObserver } | null = null;
  let pushed = false;

  const release = () => { if (!cur) return; cur.io?.disconnect(); cur.details.append(cur.fold); };

  function observe() {
    if (!cur || !('IntersectionObserver' in window)) return;
    const chips = $$<HTMLAnchorElement>('nav.outline a', cur.fold);
    const map = new Map(chips.map((c) => [c.getAttribute('href')!.slice(1), c]));
    cur.io = new IntersectionObserver((es) => es.forEach((en) => {
      if (!en.isIntersecting) return;
      const chip = map.get((en.target as HTMLElement).id); if (!chip) return;
      chips.forEach((c) => c.setAttribute('aria-current', String(c === chip)));
      const nav = chip.closest('nav')!; nav.scrollTo({ left: chip.offsetLeft - nav.clientWidth / 3, behavior: 'auto' });
    }), { root: bodyEl, rootMargin: '-84px 0px -68% 0px' });
    map.forEach((_, id) => { const el = document.getElementById(id); if (el) cur!.io!.observe(el); });
  }

  function updateNav() {
    const ids = h.order(); const i = ids.indexOf(cur!.id);
    $1<HTMLButtonElement>('[data-sheet-prev]', dlg!)!.disabled = i <= 0;
    $1<HTMLButtonElement>('[data-sheet-next]', dlg!)!.disabled = i < 0 || i >= ids.length - 1;
  }

  function open(id: string, o: { push?: boolean; at?: string } = {}) {
    const details = foldOf(id); const fold = details?.querySelector<HTMLElement>(':scope > .fold-body');
    if (!details || !fold) return;
    const origin = cur ? cur.origin : id;
    release();
    bodyEl.replaceChildren(fold);
    const info = h.info(id);
    $1('[data-sheet-num]', dlg!)!.textContent = document.querySelector(`#${CSS.escape(id)} .gnum`)?.textContent ?? '';
    $1('[data-sheet-tier]', dlg!)!.textContent = info.tierText; $1('[data-sheet-name]', dlg!)!.textContent = info.name;
    // "a pillar was opened" in the Guide is the sheet opening on it. Measured here rather than on the
    // summary that triggers it, because the sheet is also reached by a deep link, by Prev/Next inside the
    // sheet itself, and by a cross-reference jump -- four doors onto one fact.
    if (cur?.id !== id) track('pillar_open', { id, from: cur ? 'sheet' : 'page' });
    cur = { id, origin, details, fold };
    if (!dlg!.open) { dlg!.showModal(); html.classList.add('sheet-open'); }
    bodyEl.scrollTop = 0; observe(); updateNav();
    const url = `#${o.at ?? `${id}/detail`}`;
    if (o.push !== false && !pushed) { history.pushState({ sheet: id }, '', url); pushed = true; } else history.replaceState({ sheet: id }, '', url);
    if (o.at) requestAnimationFrame(() => document.getElementById(o.at!)?.scrollIntoView({ block: 'start' }));
    $1<HTMLButtonElement>('[data-sheet-close]', dlg!)!.focus({ preventScroll: true });
  }

  function close(fromPop = false) {
    if (!cur) return;
    const { id, origin } = cur; release(); cur = null;
    if (dlg!.open) dlg!.close();
    html.classList.remove('sheet-open');
    if (id !== origin) h.scrollToId(id);                 // moved between pillars inside the sheet: land where you ended
    // Closing during a browser-driven navigation (Back, or a hash link) must not touch the URL the browser just set.
    if (pushed) { pushed = false; if (!fromPop) history.back(); } else if (!fromPop) history.replaceState(null, '', `#${id}`);
  }

  const step = (dir: number) => {
    if (!cur) return; const ids = h.order(); const n = ids[ids.indexOf(cur.id) + dir]; if (!n) return;
    open(n, { push: false });
    h.scrollToId(n);                                     // the page behind the backdrop follows, so closing lands where you already are
  };

  // ---- events ----
  // Esc. The `close` event is queued, so a stale one can arrive after we already reopened for another pillar: ignore it then.
  dlg.addEventListener('close', () => { if (cur && !dlg.open) close(); });
  dlg.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    if (t === dlg || t.closest('[data-sheet-close]')) { close(); return; }        // backdrop or close button
    if (t.closest('[data-sheet-prev]')) { step(-1); return; }
    if (t.closest('[data-sheet-next]')) { step(1); return; }
    const a = t.closest<HTMLAnchorElement>('a[href^="#"]');
    if (!a || e.metaKey || e.ctrlKey || e.shiftKey || !cur) return;
    const id = a.getAttribute('href')!.slice(1);
    if (a.closest('nav.outline')) {                                                // jump within the sheet
      e.preventDefault(); document.getElementById(id)?.scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'start' });
      history.replaceState({ sheet: cur.id }, '', `#${id}`); return;
    }
    if (h.isPillar(id)) {                                                          // another pillar: leave a bookmark and go
      e.preventDefault(); const from = cur.id; const quote = a.closest('p,li,td')?.textContent?.trim().replace(/\s+/g, ' ').slice(0, 120) ?? '';
      close(); h.jump(from, id, quote);
    }
  });
  // ← / → move between details, unless the reader is typing or the key belongs to a widget that uses it.
  dlg.addEventListener('keydown', (e) => {
    if ((e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || !cur) return;
    const t = e.target as HTMLElement;
    if (t.closest('input,textarea,select,[contenteditable],[role="tab"],[role="slider"]') || t.isContentEditable) return;
    e.preventDefault(); step(e.key === 'ArrowRight' ? 1 : -1);
  });
  addEventListener('hashchange', () => { if (!cur) resolveHash(); });     // a #pillar/detail link followed on this page
  addEventListener('popstate', (e) => {
    if (e.state?.sheet) { open(e.state.sheet, { push: false }); pushed = true; } else if (cur) close(true);
  });
  $$<HTMLElement>('details.fold > summary').forEach((s) => {
    s.setAttribute('aria-haspopup', 'dialog');
    s.addEventListener('click', (e) => { e.preventDefault(); open(idOfFold(s)); });
  });

  function resolveHash() {
    const raw = decodeURIComponent(location.hash.slice(1)); if (!raw) return false;
    const m = /^([\w-]+)\/detail$/.exec(raw);
    if (m && foldOf(m[1])) { h.scrollToId(m[1]); open(m[1], { push: false }); return true; }
    const el = document.getElementById(raw); const det = el?.closest('details.fold');
    if (el && det) { const id = idOfFold(det); h.scrollToId(id); open(id, { push: false, at: raw }); return true; }
    return false;
  }
  return { open, isOpen: () => !!cur, resolveHash };
}
