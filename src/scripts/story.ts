// The Story view: length toggle, a random illustrative team, a strip that follows you, a ledger that grows as you read, and a
// reader that opens any pillar INSIDE the story (nothing here navigates away). Progressive enhancement: without JavaScript the
// page shows every chapter, every ledger line, and the pillars as an appendix that the same #links jump to.
import { $$, $1, readData, reduceMotion, initTheme, initViewSwitch, initCopy, initMore, initWalk } from './common';
import { initScorecard } from './scorecard';
import { fmt } from '../i18n/format';
import type { Checklist, CastPalette } from '../lib/data';

interface Data { cast: { team: string; agent: string }[]; ui: Record<string, string>; locale: string; order: string[]; checklist: Checklist; lookHrefs: Record<string, string>; casts: CastPalette[] }
const D = readData<Data>();
const html = document.documentElement;
initTheme(); initViewSwitch(); initCopy(); initMore(); initWalk(); initScorecard(D.checklist);

// ---- short / full
const setMode = (m: 'short' | 'full') => {
  html.dataset.story = m;
  try { localStorage.setItem('lean-agentic-story', m); } catch { /* storage may be blocked */ }
  $$('[data-mode]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === m)));
  update();
};
$$('[data-mode]').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode as 'short' | 'full')));

// ---- look: each look also has its own address, so swapping one rewrites the address to match. The two can disagree only
// for as long as this line takes to run: whatever the page ended up wearing is what the URL then says it is wearing.
const LOOKS = ['newspaper', 'comic', 'night'];
const setLook = (k: string, push = true) => {
  html.dataset.look = k;
  try { localStorage.setItem('lean-agentic-look', k); } catch { /* storage may be blocked */ }
  $$('[data-look-set]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.lookSet === k)));
  const href = D.lookHrefs?.[k];
  if (push && href && new URL(href, location.href).pathname !== location.pathname) history.replaceState(null, '', href + location.hash);
  update();
};
$$('[data-look-set]').forEach((b) => b.addEventListener('click', () => setLook(b.dataset.lookSet!)));
{ // /story/ wears whatever the reader last chose, so on arrival the address is corrected to name that look, not left lying
  const k = LOOKS.includes(html.dataset.look ?? '') ? html.dataset.look! : 'night';
  html.dataset.look = k;
  $$('[data-look-set]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.lookSet === k)));
  const href = D.lookHrefs?.[k];
  if (href && new URL(href, location.href).pathname !== location.pathname) history.replaceState(null, '', href + location.hash);
}

// ---- a random illustrative team, stable for the visit, changeable on request
// the panels are drawn in the team's own colours: four custom properties, repainted rather than re-rendered
const paint = (i: number) => {
  const p = D.casts?.[i]; if (!p) return;
  const s = document.documentElement.style;
  s.setProperty('--cp-bot', p.bot); s.setProperty('--cp-one', p.one); s.setProperty('--cp-two', p.two); s.setProperty('--cp-three', p.three);
};
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
const show = (i: number) => {
  const c = D.cast[i];
  $$('[data-team]').forEach((e) => { e.textContent = e.hasAttribute('data-cap') ? cap(c.team) : c.team; });
  $$('[data-agent]').forEach((e) => { e.textContent = c.agent; });
  $1('[data-cast-line]')!.textContent = fmt(D.ui.storyCast, { team: c.team, agent: c.agent });
  paint(i);
  try { sessionStorage.setItem('lean-agentic-cast', String(i)); } catch { /* storage may be blocked */ }
};
let cast = -1;
try { cast = Number(sessionStorage.getItem('lean-agentic-cast') ?? -1); } catch { /* storage may be blocked */ }
if (!(cast >= 0 && cast < D.cast.length)) cast = Math.floor(Math.random() * D.cast.length);
show(cast);
$1('[data-cast-next]')!.addEventListener('click', () => { let n = cast; while (D.cast.length > 1 && n === cast) n = Math.floor(Math.random() * D.cast.length); cast = n; show(n); });

// ---- where you are: the strip highlights the current zone, the ledger fills in what has been stopped so far
const zones = $$('.zone'); const chapters = $$('.chapter'); const links = $$('[data-zone-link]'); const items = $$('.ledger li');
const at = (els: HTMLElement[], line: number) => { let cur = -1; els.forEach((e, i) => { if (e.getBoundingClientRect().top <= line) cur = i; }); return cur; };
let lastZone = -2;
function update() {
  const line = innerHeight * 0.4;
  const zone = at(zones, line);
  const chapter = html.dataset.story === 'short' ? -1 : at(chapters, line);
  const reachedEnd = $1('[data-end]')!.getBoundingClientRect().top <= innerHeight * 0.9;
  links.forEach((a, i) => { if (i === zone) a.setAttribute('aria-current', 'step'); else a.removeAttribute('aria-current'); });
  if (zone !== lastZone) {   // on a narrow screen the strip scrolls sideways: keep the current zone in view
    lastZone = zone; const a = links[zone]; const ol = a?.closest('ol');
    if (a && ol && ol.scrollWidth > ol.clientWidth) ol.scrollTo({ left: a.getBoundingClientRect().left - ol.getBoundingClientRect().left + ol.scrollLeft - (ol.clientWidth - a.offsetWidth) / 2, behavior: reduceMotion() ? 'auto' : 'smooth' });
  }
  items.forEach((li) => {
    const on = reachedEnd || (html.dataset.story === 'short' ? Number(li.dataset.zone) <= zone : Number(li.dataset.chapter) <= chapter);
    if (on) li.setAttribute('data-on', ''); else li.removeAttribute('data-on');
  });
}
let ticking = false;
const onScroll = () => { if (!ticking) { ticking = true; requestAnimationFrame(() => { ticking = false; update(); }); } };
addEventListener('scroll', onScroll, { passive: true }); addEventListener('resize', onScroll);

// ---- the reader: a pillar opens here, in the story's own drawer. The page holds ONE copy of each pillar; the reader adopts it.
const dlg = $1<HTMLDialogElement>('[data-reader]')!;
const rbody = $1('[data-r-body]', dlg)!;
const prev = $1<HTMLButtonElement>('[data-r-prev]', dlg)!; const next = $1<HTMLButtonElement>('[data-r-next]', dlg)!;
const viewOf = (id: string) => document.querySelector<HTMLElement>(`[data-pv="${CSS.escape(id)}"]`);
const isPillar = (id: string) => D.order.includes(id);
const hashId = () => { const h = decodeURIComponent(location.hash.slice(1)); return isPillar(h) ? h : null; };
let cur: string | null = null; let home: { view: HTMLElement; parent: Element; before: Node | null } | null = null;
let opener: HTMLElement | null = null; let pushed = false;

function release() { if (home) { home.parent.insertBefore(home.view, home.before); home = null; } }
function show1(id: string) {
  const v = viewOf(id); if (!v) return;
  release();
  home = { view: v, parent: v.parentElement!, before: v.nextSibling };
  rbody.replaceChildren(v);
  $1('[data-r-tier]', dlg)!.textContent = [v.dataset.num, v.dataset.tier].filter(Boolean).join(' · ');
  $1('[data-r-name]', dlg)!.textContent = v.dataset.name ?? id;
  $1('[data-r-from]', dlg)!.textContent = v.dataset.from ?? '';
  const i = D.order.indexOf(id); prev.disabled = i <= 0; next.disabled = i >= D.order.length - 1;
  rbody.scrollTop = 0; cur = id;
}
function open(id: string, push = true) {
  if (!viewOf(id)) return;
  const wasOpen = !!cur;
  if (!wasOpen) opener = document.activeElement as HTMLElement | null;
  show1(id);
  if (!dlg.open) dlg.showModal();
  html.classList.add('reader-open');
  if (push) {
    if (!pushed && !wasOpen) { history.pushState({ reader: true }, '', `#${id}`); pushed = true; }
    else history.replaceState(pushed ? { reader: true } : null, '', `#${id}`);
  }
}
function close(fromPop = false) {
  if (!cur) return;
  cur = null; release(); rbody.replaceChildren();
  if (dlg.open) dlg.close();
  html.classList.remove('reader-open');
  if (pushed) { pushed = false; if (!fromPop) history.back(); }
  else if (!fromPop && location.hash && isPillar(decodeURIComponent(location.hash.slice(1)))) history.replaceState(null, '', location.pathname + location.search);
  opener?.focus?.(); opener = null;
}
const step = (d: number) => { const i = D.order.indexOf(cur ?? ''); const n = D.order[i + d]; if (n) open(n); };
prev.addEventListener('click', () => step(-1)); next.addEventListener('click', () => step(1));
$1('[data-r-close]', dlg)!.addEventListener('click', () => close());
dlg.addEventListener('close', () => { if (cur && !dlg.open) close(); });        // Esc
dlg.addEventListener('click', (e) => { if (e.target === dlg) close(); });        // the backdrop

// a #pillar link anywhere (cards, chips, ledger, scorecard, links inside a pillar) opens that pillar here; other #anchors scroll as usual
document.addEventListener('click', (e) => {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return;
  const a = (e.target as Element).closest<HTMLAnchorElement>('a[href^="#"]'); if (!a) return;
  const id = decodeURIComponent(a.getAttribute('href')!.slice(1));
  if (!isPillar(id)) return;
  e.preventDefault(); open(id);
});
addEventListener('popstate', () => { const id = hashId(); if (id) open(id, false); else if (cur) close(true); });
addEventListener('hashchange', () => { const id = hashId(); if (id && id !== cur) open(id, false); });
addEventListener('keydown', (e) => { if (!cur || dlg.open === false) return; if (e.key === 'ArrowLeft' && e.altKey) step(-1); if (e.key === 'ArrowRight' && e.altKey) step(1); });

setMode(html.dataset.story === 'full' ? 'full' : 'short');
if (hashId()) open(hashId()!, false);
