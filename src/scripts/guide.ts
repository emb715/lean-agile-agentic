import { $$, $1, readData, reduceMotion, initCopy, initMore, initWalk, initDrift, initFlagClock, initViewSwitch, initTheme, initBackToMethod, track } from './common';
import { fmt } from '../i18n/format';
import { initScorecard } from './scorecard';
import { initSheet } from './sheet';
import { initDesk } from './desk';
import { mountDesk, type DeskContext } from './desk-mount';
import type { Checklist } from '../lib/data';

interface PillarInfo { id: string; name: string; short: string; tier: number; tierLabel: string; tierText: string; rule: string; goal: string; blurb: string }
interface Data { pillars: Record<string, PillarInfo>; pains: { id: string; label: string; pillars: string[] }[]; roles: { id: string; who: string; pains: string[] }[]; order: string[]; checklist: Checklist; tourName: string; total: number; ui: Record<string, string>; desk: DeskContext }
// The decoration layer's behaviour is optional: without ./flourish.ts these are no-ops (see verify-flourish-removable).
const layer = import.meta.glob<typeof import('./flourish')>('./flourish.ts', { eager: true });
const flourish: typeof import('./flourish') = Object.values(layer)[0] ?? ({
  isOn: () => false, apply() {}, show(el: HTMLElement) { el.style.opacity = '1'; }, sweep() {}, sweepSoon() {}, spotlight() {},
} as typeof import('./flourish'));
const D = readData<Data>();
const U = D.ui;
const wrap = $1('[data-wrap]')!;

initCopy(); initMore(); initWalk(); initDrift(); initFlagClock(); initViewSwitch(); initScorecard(D.checklist); initBackToMethod();

// ---------- theme (persisted) ----------
initTheme();

// ---------- helpers ----------
const spreadEl = (id: string) => document.getElementById(id) as HTMLElement | null;
const isSpread = (id: string) => !!D.pillars[id];
function scrollToId(id: string, spot = false) {
  const el = spreadEl(id); if (!el) return;
  if (el.hasAttribute('data-spread')) flourish.show(el); else { el.style.opacity = '1'; el.style.transform = 'none'; }
  scrollTo({ top: el.getBoundingClientRect().top + scrollY - 54, behavior: reduceMotion() ? 'auto' : 'smooth' });
  if (spot) setTimeout(() => flourish.spotlight(id), 340);
}
// the desk (notes + ask) is optional on top: the page is complete without it, and nothing below depends on it.
// Its "go to" lands on the pillar's spread (ids inside a folded detail live in the sheet; scrollToId handles the spread only).
mountDesk(initDesk(), D.desk, { pillarName: (id) => D.pillars[id]?.name ?? id, scrollToId: (id) => { const p = document.getElementById(id); const spread = p?.closest<HTMLElement>('[data-spread]'); scrollToId(spread?.id ?? id, true); } });

// ---------- doors + pain filter ----------
let door: string | null = null;
const sel = new Set<string>();
const matches = () => {
  const on = D.pains.filter((p) => sel.has(p.id)); if (!on.length) return null;
  const set = new Set(on.flatMap((p) => p.pillars));
  return D.order.filter((id) => set.has(id));
};
// one implementation of "a door is open": the button toggles, and the hash resolver at the bottom of this
// file opens one outright for a deep link from the Overview's hero CTAs. null closes all four.
function openDoor(id: string | null) {
  door = id;
  $$('[data-door]').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.door === door)));
  $$('[data-dpanel]').forEach((p) => { p.hidden = p.dataset.dpanel !== door; });
}
$$('[data-door]').forEach((b) => b.addEventListener('click', () => openDoor(door === b.dataset.door ? null : b.dataset.door!)));
function applyFilter() {
  const m = matches();
  $$('[data-spread]').forEach((e) => { e.hidden = !!m && !m.includes(e.id); });
  $$('[data-band]').forEach((b) => {
    const t = b.dataset.band; b.hidden = !!m && !$$('[data-spread]').some((e) => !e.hidden && D.pillars[e.id].tier === Number(t));
  });
  $1('[data-filter-note]')!.textContent = m ? fmt(U.filterSome, { m: m.length, n: D.total }) : fmt(U.filterNone, { n: D.total });
  flourish.apply(); setTimeout(flourish.sweep, 60);
  if (tour) { tour = false; tourAt = 0; renderPill(); }
}
$$<HTMLInputElement>('[data-pain]').forEach((c) => c.addEventListener('change', () => { c.checked ? sel.add(c.dataset.pain!) : sel.delete(c.dataset.pain!); applyFilter(); }));
$1('[data-clear-pains]')!.addEventListener('click', () => { sel.clear(); $$<HTMLInputElement>('[data-pain]').forEach((c) => { c.checked = false; }); applyFilter(); });

// ---------- who's asking ----------
// The chips narrow the QUESTION LIST, not the page: matches() above is untouched, so picking a role can never
// hide a pillar from a reader, and "everyone" is one click away. Switching role does untick a question it
// hides -- a filter still in force with its checkbox out of sight is the one state this panel must not reach.
let who: string | null = null;
const painEls = $$<HTMLInputElement>('[data-pain]').map((input) => ({ id: input.dataset.pain!, input, label: input.closest<HTMLElement>('.pain')! }));
function pickWho(id: string | null) {
  who = id;
  const r = D.roles.find((x) => x.id === who) ?? null;
  $$('[data-role]').forEach((b) => b.setAttribute('aria-pressed', String((b.dataset.role || null) === who)));
  const line = $1('[data-who]')!;
  line.hidden = !r;
  // the count is its own element so it cannot be broken across lines away from the titles it qualifies
  if (r) { $1('[data-who-text]')!.textContent = r.who; $1('[data-who-n]')!.textContent = fmt(U.whoQuestions, { m: r.pains.length, n: painEls.length }); }
  let dropped = false;
  painEls.forEach((p) => {
    const show = !r || r.pains.includes(p.id);
    p.label.hidden = !show;
    if (!show && p.input.checked) { p.input.checked = false; sel.delete(p.id); dropped = true; }
  });
  if (dropped) applyFilter();
  track('who_pick', { who: who ?? 'everyone' });
}
$$('[data-role]').forEach((b) => b.addEventListener('click', () => { const id = b.dataset.role || null; pickWho(id === who ? null : id); }));

// ---------- peek (beside the sentence) and bookmark ----------
const peekBox = $1('[data-peekbox]')!; const markBox = $1('[data-markbox]')!;
interface PeekS { id: string; from: string | null; fx: number; fy: number; quote: string; sy: number }
let peek: PeekS | null = null; let mark: (PeekS & { name: string }) | null = null;
let hl: HTMLElement | null = null; let opener: HTMLElement | null = null;
const rel = (el: Element) => { const w = wrap.getBoundingClientRect(), r = el.getBoundingClientRect(); return { w, r }; };
function place(el: Element) {
  const { w, r } = rel(el); const cw = Math.min(320, w.width - 24);
  let x = r.right - w.left + 18;
  if (x + cw > w.width - 6) x = r.left - w.left - cw - 18;
  if (x < 6) x = Math.max(6, Math.min(w.width - cw - 6, r.left - w.left));
  return { x: Math.round(x), y: Math.round(r.bottom - w.top + 10) };
}
const unlight = () => { if (hl) { hl.style.background = ''; hl = null; } };
function openPeek(id: string, el: HTMLElement) {
  unlight(); opener = el;
  const p = place(el); const pi = D.pillars[id];
  if (el.tagName === 'A') { el.style.background = 'var(--marker)'; hl = el; }
  const host = el.closest<HTMLElement>('[data-spread]'); const para = el.closest('p,li');
  const { w, r } = rel(el);
  peek = { id, from: host ? host.id : null, fx: p.x, fy: Math.round(r.top - w.top), quote: para ? para.textContent!.trim().replace(/\s+/g, ' ').slice(0, 120) : '', sy: scrollY };
  $1('[data-pk-tier]')!.textContent = pi.tierText; $1('[data-pk-name]')!.textContent = pi.name; $1('[data-pk-rule]')!.textContent = pi.rule; $1('[data-pk-goal]')!.textContent = fmt(U.goalIs, { goal: pi.goal });
  peekBox.style.left = `${p.x}px`; peekBox.style.top = `${p.y}px`; peekBox.hidden = false;
  $1<HTMLButtonElement>('[data-peek-go]')!.focus({ preventScroll: true });
}
function closePeek(restoreFocus = true) { unlight(); peekBox.hidden = true; peek = null; if (restoreFocus) opener?.focus({ preventScroll: true }); }
function renderMark() {
  markBox.hidden = !mark;
  if (mark) { markBox.style.left = `${mark.fx}px`; markBox.style.top = `${mark.fy}px`; $1('[data-mk-quote]')!.textContent = mark.quote ? `“${mark.quote}…”` : U.markMid; }
  renderPill(); renderMap();
}
function gotoPeek() {
  if (!peek) return; const pk = peek;
  closePeek(false);
  mark = pk.from ? { ...pk, name: D.pillars[pk.from]?.name ?? U.whereYouWere } : null;
  renderMark(); setTimeout(() => scrollToId(pk.id, true), 30);
}
function back() {
  if (!mark) return;
  scrollTo({ top: mark.sy, behavior: reduceMotion() ? 'auto' : 'smooth' });
  setTimeout(() => { mark = null; renderMark(); }, 700);
}
wrap.addEventListener('click', (e) => {
  if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey) return;
  const t = e.target as Element;
  const card = t.closest<HTMLElement>('[data-card]');
  if (card) { openPeek(card.dataset.card!, card); return; }
  const a = t.closest<HTMLAnchorElement>('a[href^="#"]');
  if (!a) return;
  const id = a.getAttribute('href')!.slice(1);
  if (!isSpread(id)) return;
  e.preventDefault(); openPeek(id, a);
});
$$('[data-peek-close]').forEach((b) => b.addEventListener('click', () => closePeek()));
$1('[data-peek-go]')!.addEventListener('click', gotoPeek);
$1('[data-mark-back]')!.addEventListener('click', back);
addEventListener('keydown', (e) => { if (e.key === 'Escape' && peek) closePeek(); });
addEventListener('resize', () => { if (peek) closePeek(false); onScroll(); });

// ---------- tour + bookmark pill ----------
let tour = false; let tourAt = 0;
const tourList = () => matches() ?? D.order;
const pill = $1('[data-pill]')!; const tourBox = $1('[data-tourbox]')!; const bm = $1('[data-bm]')!;
function renderPill() {
  const list = tourList(); const at = Math.min(tourAt, list.length - 1);
  tourBox.hidden = !tour; bm.hidden = !mark; pill.hidden = !tour && !mark;
  if (tour) {
    $1('[data-tour-name]')!.textContent = D.tourName; $1('[data-tour-stop]')!.textContent = D.pillars[list[at]]?.name ?? '';
    $1('[data-tour-count]')!.textContent = fmt(U.tourStop, { n: at + 1, m: list.length });
    $1('[data-tour-next]')!.textContent = at >= list.length - 1 ? U.finish : U.tourNext;
    $1('[data-tour-dots]')!.replaceChildren(...list.map((_, i) => { const b = document.createElement('button'); b.type = 'button'; b.setAttribute('aria-label', fmt(U.tourStopAria, { n: i + 1 })); b.className = i <= at ? 'on' : ''; b.addEventListener('click', () => tourGo(i)); return b; }));
  }
  if (mark) $1('[data-bm-label]')!.textContent = fmt(U.backTo, { name: mark.name });
}
// one call site for "the tour reached a stop", so the drop-off curve counts stops and not button presses:
// arriving at stop 7 by Next, by a dot, or by starting over is the same fact about the reader.
function tourGo(i: number) { const l = tourList(); tourAt = Math.max(0, Math.min(l.length - 1, i)); renderPill(); track('tour_progress', { stop: tourAt + 1, of: l.length, pillar: l[tourAt] }); scrollToId(l[tourAt], true); }
// extracted so the hash resolver can start the tour too: a CTA labelled "Take the tour" that only
// reveals the start button is not honest about what it does. The button walks you to stop one; the deep
// link passes false, because there the doors are what the reader should land on (see the resolver below).
function startTour(walk = true) { tour = true; tourAt = 0; renderPill(); renderMap(); track('tour_progress', { stop: 1, of: tourList().length, pillar: tourList()[0] }); if (walk) setTimeout(() => scrollToId(tourList()[0], true), 30); }
$1('[data-tour-start]')!.addEventListener('click', () => startTour());
$1('[data-tour-prev]')!.addEventListener('click', () => tourGo(tourAt - 1));
// finishing is its own fact, and the only one that cannot be read off the stop numbers: a reader who stops
// at 26 and a reader who presses Finish at 26 look identical in the progress curve.
$1('[data-tour-next]')!.addEventListener('click', () => { const l = tourList(); if (tourAt >= l.length - 1) { tour = false; tourAt = 0; renderPill(); renderMap(); track('tour_progress', { stop: l.length, of: l.length, pillar: 'finished' }); } else tourGo(tourAt + 1); });
$1('[data-tour-exit]')!.addEventListener('click', () => { tour = false; tourAt = 0; renderPill(); renderMap(); });
bm.addEventListener('click', back);

// ---------- "you are here" map ----------
let cur = D.order[0]; let deep = false; let mapOpen = false;
const mapEl = $1('[data-map]')!;
const groups = [0, 1, 2, 3].map((t) => ({ tier: t, items: D.order.filter((id) => D.pillars[id].tier === t) }));
function renderMap() {
  const ci = Math.max(0, D.order.indexOf(cur)); const p = D.pillars[cur];
  mapEl.hidden = !(deep && !((tour || mark) && innerWidth < 720));
  $1('[data-map-open]')!.hidden = !mapOpen; $1('[data-map-closed]')!.hidden = mapOpen;
  $1('[data-map-count2]')!.textContent = `${ci + 1} / ${D.total}`; $1('[data-map-count]')!.textContent = `${ci + 1} / ${D.total}`;
  $1('[data-map-tier]')!.textContent = p ? p.tierText : ''; $1<HTMLElement>('[data-map-bar]')!.style.width = `${Math.round(((ci + 1) / D.total) * 100)}%`;
  $1('[data-map-groups]')!.replaceChildren(...groups.map((g) => {
    const d = document.createElement('div'); d.className = 'grp';
    const n = document.createElement('span'); n.className = 'n'; n.textContent = fmt(U.tierN, { n: g.tier }); d.append(n);
    g.items.forEach((id) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = D.pillars[id].short; b.setAttribute('aria-current', String(id === cur)); b.addEventListener('click', () => { mapOpen = false; renderMap(); setTimeout(() => scrollToId(id, true), 20); }); d.append(b); });
    return d;
  }));
  const bk = $1<HTMLButtonElement>('[data-map-back]')!; bk.hidden = !mark; if (mark) bk.textContent = fmt(U.mapBackTo, { name: mark.name });
}
$$('[data-map-toggle]').forEach((b) => b.addEventListener('click', () => { mapOpen = !mapOpen; renderMap(); }));
$1('[data-map-back]')!.addEventListener('click', back);
function onScroll() { const d = scrollY > 300; if (d !== deep) { deep = d; if (!deep) mapOpen = false; renderMap(); } }
addEventListener('scroll', onScroll, { passive: true });
if ('IntersectionObserver' in window) {
  const io = new IntersectionObserver((es) => es.forEach((en) => { if (en.isIntersecting && cur !== en.target.id) { cur = en.target.id; renderMap(); } }), { rootMargin: '-42% 0px -52% 0px' });
  $$('[data-spread]').forEach((e) => io.observe(e));
}
// ---------- reading sheet (the detail, in a wide panel) ----------
const sheet = initSheet({
  info: (id) => ({ name: D.pillars[id].name, tierText: D.pillars[id].tierText }),
  order: () => D.order.filter((id) => { const a = document.getElementById(id); return !!a && !a.hidden && !!a.querySelector('details.fold'); }),
  isPillar: isSpread,
  scrollToId,
  jump: (from, to, quote) => {
    const sum = document.querySelector<HTMLElement>(`#${from} details.fold > summary`) ?? spreadEl(from)!;
    const { w, r } = rel(sum);
    mark = { id: to, from, fx: Math.round(Math.max(6, Math.min(r.left - w.left, w.width - 340))), fy: Math.round(r.top - w.top), quote, sy: scrollY, name: D.pillars[from].name };
    renderMark(); setTimeout(() => scrollToId(to, true), 30);
  },
});
// ---------- deep link into a door (/guide/#panel-pain from the Overview's hero CTAs) ----------
// A fragment on its own cannot reach these panels: they are [hidden], and guide.css makes that
// display:none !important, so the browser will not even scroll to the target. This is what opens them.
// JavaScript-only, which costs nothing in parity: the doors are buttons with a click handler and have
// never had a no-JS path, so there is none to keep. The three values are disjoint from everything
// sheet.resolveHash accepts (#<pillar>/detail, or an id inside a details.fold), so both resolvers read
// the same hash and at most one of them recognises it.
const DOORS: Record<string, string> = { 'panel-pain': 'pain', 'panel-browse': 'browse', 'panel-guided': 'guided' };
// #who-<role> opens the pain door with that role picked, which is how a reader gets SENT their own way in --
// the likeliest arrival for anyone who is not an engineer. Disjoint from both resolvers' other inputs: no
// pillar id and no heading slug in the content starts with "who-", and these carry no slash.
const WHO = /^who-([a-z]+)$/;
// .g-ways is the block holding the "choose your own way in" label and the row of four doors; the panels
// sit directly under it. Landing on the panel put the panel's top edge at the top of the screen and both
// of those off it, so the reader arrived having no sight of what they chose or what else was on offer.
const ways = $1('.g-ways')!;
const scrollToDoors = () => scrollTo({ top: Math.max(0, ways.getBoundingClientRect().top + scrollY - 54), behavior: reduceMotion() ? 'auto' : 'smooth' });
function resolveDoorHash() {
  const id = location.hash.slice(1);
  const w = WHO.exec(id);
  const role = w && D.roles.some((r) => r.id === w[1]) ? w[1] : null;
  const d = DOORS[id] ?? (role ? 'pain' : undefined);
  if (!d) return;
  openDoor(d);
  if (role) pickWho(role);
  // the guided door: starting the tour is what the reader asked for. It starts without walking to stop
  // one, so that this last scroll is the only one, whichever of the three doors the link opened.
  if (d === 'guided') startTour(false);
  scrollToDoors();
  // the browser keeps trying to scroll to the fragment while the document loads, and the panel only
  // becomes findable once openDoor has unhidden it — so on a cold load its scroll lands after this one
  // and puts the panel's top edge back at the top of the screen. Repeating on load makes this the last
  // word. On a hashchange the document is already complete and the scroll above is the only one.
  if (document.readyState !== 'complete') addEventListener('load', scrollToDoors, { once: true });
}
addEventListener('hashchange', resolveDoorHash);

renderMap(); onScroll();
flourish.apply();
sheet.resolveHash();
resolveDoorHash();
