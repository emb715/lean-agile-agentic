import { $$, $1, readData, scrollToId, initCopy, initMore, initToggleAll, initSpy, initWalk, initDrift, initFlagClock, initViewSwitch, initTheme, track } from './common';
import { initScorecard } from './scorecard';
import { initDesk } from './desk';
import { mountDesk, type DeskContext } from './desk-mount';
import { rankPillars, pickSummary, type PillarLite } from '../lib/logic';
import type { Pain, Tour, Checklist } from '../lib/data';
import { fmt, plural } from '../i18n/format';

interface PillarInfo extends PillarLite { id: string; num: string; name: string; tierName: string; rule: string; srcs: number }
interface Data { pillars: Record<string, PillarInfo>; pains: Pain[]; tours: Tour[]; checklist: Checklist; order: string[]; initialPains: string[]; ui: Record<string, string>; desk: DeskContext }
const D = readData<Data>();
const U = D.ui;

initCopy(); initMore(); initToggleAll(); initWalk(); initDrift(); initFlagClock(); initViewSwitch(); initTheme();
// the desk (notes + ask) is optional on top: the page is complete without it, and nothing below depends on it
mountDesk(initDesk(), D.desk, { pillarName: (id) => D.pillars[id]?.name ?? id, scrollToId: (id) => scrollToId(id) });
// a link from the Guide (#gates/detail) or to an anchor inside a detail: open that fold and go there
(() => {
  const raw = decodeURIComponent(location.hash.slice(1)); if (!raw) return;
  const m = /^([\w-]+)\/detail$/.exec(raw); const el = m ? document.getElementById(m[1]) : document.getElementById(raw);
  const det = (m ? el?.querySelector('details.detail') : el?.closest('details.detail')) as HTMLDetailsElement | null | undefined;
  if (!el || !det) return;
  det.open = true; requestAnimationFrame(() => (m ? el : el).scrollIntoView({ block: 'start' }));
})();
initSpy((id) => { $$('[data-nav]').forEach((a) => a.classList.toggle('on', a.dataset.nav === id)); });
// "a pillar was opened" in this view is its detail fold being opened BY HAND. On the summary's click, not
// on the details' toggle: Expand all flips all twenty-seven at once, and twenty-seven opens that nobody read
// would drown the ones somebody did. Only the opening direction counts -- closing is not a second read.
document.addEventListener('click', (e) => {
  const s = (e.target as Element).closest('details.detail > summary');
  const det = s?.parentElement as HTMLDetailsElement | undefined;
  if (det && !det.open) track('pillar_open', { id: det.closest('article[id]')?.id ?? 'unknown', from: 'fold' });
});

// ---- peek data: read from the rendered page, like the original ----
interface Peek { num: string; name: string; tier: string; rule: string; goal: string; body: string; srcs: number }
const peeks: Record<string, Peek> = {};
$$('article.pillar').forEach((a) => {
  peeks[a.id] = {
    num: a.querySelector('.num')?.textContent?.trim() ?? '', name: a.querySelector('h3')?.textContent?.trim() ?? a.id,
    tier: D.pillars[a.id]?.tierName ?? '', rule: a.querySelector('.rule-line')?.textContent?.trim() ?? '', goal: a.querySelector('.goal span:not(.l)')?.textContent?.trim() ?? '',
    body: a.querySelector('.body > p')?.textContent?.trim() ?? '',
    srcs: a.querySelectorAll('a[target="_blank"]').length,
  };
});
const labelFor = (id: string) => peeks[id]?.name ?? document.getElementById(id)?.querySelector('h2,h3')?.textContent?.trim() ?? U.whereYouWere;

// ---- routes ----
const routeBtns = $$('[data-route]');
routeBtns.forEach((b) => b.addEventListener('click', () => {
  routeBtns.forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  $$('[data-panel]').forEach((p) => { p.hidden = p.dataset.panel !== b.dataset.route; });
}));

// ---- pains -> ranked pillars ----
const selected = new Set(D.initialPains);
function renderPicks() {
  const picks = rankPillars([...selected], D.pains, D.pillars, D.order);
  $1('[data-pick-summary]')!.textContent = pickSummary(U, selected.size, picks.length);
  $1('[data-picks]')!.replaceChildren(...picks.map((k) => {
    const li = document.createElement('li');
    li.innerHTML = '<a></a><span class="t"></span><span class="d"></span>';
    const a = li.querySelector('a')!; a.href = `#${k.id}`; a.textContent = k.short;
    li.querySelector('.t')!.textContent = fmt(U.tierN, { n: k.tier });
    li.querySelector('.d')!.textContent = k.blurb + (k.score > 1 ? fmt(U.picksFixes, { n: k.score }) : '');
    return li;
  }));
}
$$<HTMLInputElement>('[data-pain]').forEach((c) => c.addEventListener('change', () => { c.checked ? selected.add(c.dataset.pain!) : selected.delete(c.dataset.pain!); renderPicks(); }));

// ---- peek + trail ----
interface Trail { id: string; name: string; y: number; quote: string }
let trail: Trail[] = [];
let peekState: { id: string; from: string | null; y: number; quote: string } | null = null;
const peekEl = $1('[data-peek]')!; const stack = $1('[data-stack]')!;
const trailEl = $1('[data-trailbox]')!; const tourEl = $1('[data-tourbox]')!;
function syncStack() { trailEl.hidden = trail.length === 0; tourEl.hidden = !tour; stack.hidden = trailEl.hidden && tourEl.hidden; }
function openPeek(id: string, from: string | null, quote: string) {
  const p = peeks[id]; if (!p) return;
  peekState = { id, from, y: scrollY, quote };
  $1('[data-pk-num]')!.textContent = p.num; $1('[data-pk-tier]')!.textContent = p.tier; $1('[data-pk-name]')!.textContent = p.name;
  $1('[data-pk-rule]')!.textContent = p.rule; $1('[data-pk-goal]')!.textContent = p.goal ? fmt(U.goalIs, { goal: p.goal }) : ''; $1('[data-pk-body]')!.textContent = p.body.length > 320 ? p.body.slice(0, 320) + '…' : p.body;
  $1('[data-pk-src]')!.textContent = p.srcs ? plural(U, 'peekSrc', p.srcs) : U.peekNoSrc;
  const fromEl = $1('[data-pk-from]')!; fromEl.hidden = !quote;
  $1('[data-pk-quote]')!.textContent = quote ? `“${quote}…”` : ''; $1('[data-pk-where]')!.textContent = from ? fmt(U.peekLeftOff, { name: labelFor(from) }) : '';
  peekEl.hidden = false; stack.hidden = true;
  $1<HTMLButtonElement>('[data-peek-go]')!.focus();
}
function closePeek() { peekEl.hidden = true; peekState = null; syncStack(); }
function renderTrail() {
  trailEl.replaceChildren(...trail.map((t, i) => {
    const b = document.createElement('button'); b.type = 'button';
    b.innerHTML = '<svg width="42" height="26" viewBox="0 0 42 26" aria-hidden="true"><path d="M40 4 C27 0 10 3 5 18" stroke="currentColor" stroke-width="1.9" fill="none" stroke-linecap="round"/><path d="M5 18 L12 12" stroke="currentColor" stroke-width="1.9" fill="none" stroke-linecap="round"/><path d="M5 18 L13 21" stroke="currentColor" stroke-width="1.9" fill="none" stroke-linecap="round"/></svg><span><span class="l"></span><span class="q"></span></span>';
    b.querySelector('.l')!.textContent = fmt(U.backTo, { name: t.name });
    b.querySelector('.q')!.textContent = t.quote ? `“${t.quote}…”` : U.trailBlank;
    b.addEventListener('click', () => { trail = trail.slice(i + 1); renderTrail(); scrollTo({ top: t.y, behavior: 'smooth' }); });
    return b;
  }));
  syncStack();
}
document.addEventListener('click', (e) => {
  if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey) return;
  const t = e.target as Element;
  const open = t.closest<HTMLElement>('[data-peek-open]');
  if (open) { openPeek(open.dataset.peekOpen!, null, ''); return; }
  const a = t.closest<HTMLAnchorElement>('main a[href^="#"]');
  if (!a || a.hasAttribute('data-nav')) return;
  const id = a.getAttribute('href')!.slice(1);
  if (!peeks[id]) return;
  e.preventDefault();
  const host = a.closest('article[id],section[id]'); const p = a.closest('p,li,td');
  openPeek(id, host && host.id !== id ? host.id : null, p ? p.textContent!.trim().replace(/\s+/g, ' ').slice(0, 180) : '');
});
$$('[data-peek-close]').forEach((b) => b.addEventListener('click', closePeek));
$1('[data-peek-go]')!.addEventListener('click', () => {
  const pk = peekState; if (!pk) return;
  const mark = pk.from ? [{ id: pk.from, name: labelFor(pk.from), y: pk.y, quote: pk.quote }] : [];
  trail = mark.concat(trail.filter((t) => t.id !== pk.from)).slice(0, 3);
  closePeek(); renderTrail(); setTimeout(() => scrollToId(pk.id), 40);
});
addEventListener('keydown', (e) => { if (e.key === 'Escape' && peekState) closePeek(); });

// ---- tours ----
let tour: Tour | null = null; let tourAt = 0;
function renderTour() {
  if (!tour) { syncStack(); return; }
  const stop = peeks[tour.stops[tourAt]];
  $1('[data-tour-name]')!.textContent = tour.name; $1('[data-tour-stop]')!.textContent = stop?.name ?? '';
  $1('[data-tour-desc]')!.textContent = stop?.rule ?? ''; $1('[data-tour-count]')!.textContent = fmt(U.tourStop, { n: tourAt + 1, m: tour.stops.length });
  $1('[data-tour-next]')!.textContent = tourAt >= tour.stops.length - 1 ? U.finish : U.tourNextStop;
  $1('[data-tour-dots]')!.replaceChildren(...tour.stops.map((_, i) => {
    const b = document.createElement('button'); b.type = 'button'; b.setAttribute('aria-label', fmt(U.tourStopAria, { n: i + 1 })); b.className = i <= tourAt ? 'on' : '';
    b.addEventListener('click', () => tourGo(i)); return b;
  }));
  syncStack();
}
// one call site for "the tour reached a stop", as in the Guide: arriving at stop 7 by Next, by a dot or by
// starting over is the same fact. `tour` names WHICH tour -- this view has several, the Guide has one.
function tourGo(i: number) { if (!tour) return; tourAt = Math.max(0, Math.min(tour.stops.length - 1, i)); renderTour(); track('tour_progress', { stop: tourAt + 1, of: tour.stops.length, pillar: tour.stops[tourAt], tour: tour.id }); scrollToId(tour.stops[tourAt]); }
$$('[data-tour-start]').forEach((b) => b.addEventListener('click', () => {
  tour = D.tours.find((t) => t.id === b.dataset.tourStart) ?? null; tourAt = 0; closePeek(); renderTour();
  if (tour) { track('tour_progress', { stop: 1, of: tour.stops.length, pillar: tour.stops[0], tour: tour.id }); setTimeout(() => scrollToId(tour!.stops[0]), 40); }
}));
$1('[data-tour-prev]')!.addEventListener('click', () => tourGo(tourAt - 1));
$1('[data-tour-next]')!.addEventListener('click', () => { if (tour && tourAt >= tour.stops.length - 1) { track('tour_progress', { stop: tour.stops.length, of: tour.stops.length, pillar: 'finished', tour: tour.id }); tour = null; tourAt = 0; renderTour(); } else tourGo(tourAt + 1); });
$1('[data-tour-exit]')!.addEventListener('click', () => { tour = null; tourAt = 0; renderTour(); });

initScorecard(D.checklist);
