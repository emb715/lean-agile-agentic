// The comic cut needs almost nothing: a theme toggle, and the same illustrative cast the Story uses, swapped in the
// drawings and in the captions at once. The page is complete without any of it.
import { $$, $1, readData, initTheme, initViewSwitch, reduceMotion } from './common';
import { fmt } from '../i18n/format';
import type { CastPalette } from '../lib/data';

interface Data { cast: { team: string; agent: string }[]; ui: Record<string, string>; locale: string; casts: CastPalette[] }
const D = readData<Data>();
initTheme(); initViewSwitch();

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
// the same session key as the Story, so walking from one to the other keeps the same team
let cast = -1;
try { cast = Number(sessionStorage.getItem('lean-agentic-cast') ?? -1); } catch { /* storage may be blocked */ }
if (!(cast >= 0 && cast < D.cast.length)) cast = Math.floor(Math.random() * D.cast.length);
show(cast);
$1('[data-cast-next]')!.addEventListener('click', () => { let n = cast; while (D.cast.length > 1 && n === cast) n = Math.floor(Math.random() * D.cast.length); cast = n; show(n); });

// ---- panels arrive as you reach them. The hidden start state lives behind data-anim, so it is never applied unless this
// runs: no script, or no appetite for motion, and every panel is drawn from the first paint.
let playing = false;                                       // while the comic plays, the playback below owns the reveals
const strip = $1('.strip');
const figures = strip ? $$('figure', strip) : [];
if (strip && !reduceMotion()) {
  strip.dataset.anim = '';
  // a panel is released once a third of it is in, far enough in that the drawing reads as arriving with it. Nothing is
  // ever unobserved: playback winds panels back, and a panel wound back must still be able to arrive on its own later.
  const io = new IntersectionObserver((entries) => {
    if (playing) return;
    entries.forEach((e) => { if (e.isIntersecting) e.target.classList.add('in'); });
  }, { rootMargin: '0px 0px -12% 0px', threshold: 0.3 });
  figures.forEach((f) => io.observe(f));
  // anything showing at all when the page loads is drawn straight away: the threshold above is for panels being scrolled
  // to, and a first panel that is only half on screen must not sit blank waiting for a scroll that may never come
  requestAnimationFrame(() => figures.forEach((f) => { if (f.getBoundingClientRect().top < innerHeight) f.classList.add('in'); }));
}

// ---- playing the comic: one panel at a time, each one drawn as it arrives, so it reads at the pace it was meant to.
// Any scroll, swipe or arrow key hands control straight back -- the reader is never carried somewhere they did not ask
// to go, and never has to find the button again to stop it.
{
  const buttons = $$<HTMLButtonElement>('[data-play]');
  const label = $1('[data-play-label]');
  const bar = $1('[data-ctl]');                            // the floating cluster: pause, the count, next
  const count = $1('[data-count]');
  const speed = $1<HTMLInputElement>('[data-speed]');
  const out = $1('[data-speed-out]');
  const SETTLE = 620;                                      // how long the smooth scroll needs before the panel is in place
  const PUT = 12;                                          // closer than this to centred and there is nothing to scroll

  // One dial: seconds a panel is given, on a ladder rather than a straight line, so a second either way is still
  // reachable at the fast end once the slow end runs to a minute. The beats inside a panel stretch with it, within
  // reason -- a panel held for a minute does not want a caption taking forty seconds to land.
  const LADDER = [2, 2.5, 3, 4, 5, 6, 8, 10, 12, 16, 20, 24, 32, 40, 48, 56, 64];
  const SPEED = 'lean-agentic-comic-speed';
  const secs = () => LADDER[Number(speed?.value ?? 3)] ?? 4;
  const beat = () => Math.min(1.5, Math.max(0.8, secs() / 4));
  const human = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

  // one timer, held in one place, so it can be counted down, cut short, or set aside when the tab goes away
  let at = -1, timer = 0, due = 0, job: (() => void) | null = null, held = 0, ticker = 0, hold = 0;
  const schedule = (ms: number, fn: () => void) => {
    clearTimeout(timer); job = fn; due = Date.now() + ms;
    timer = window.setTimeout(() => { job = null; fn(); }, ms);
  };
  const cancel = () => { clearTimeout(timer); job = null; due = 0; held = 0; hold = 0; };

  const tick = () => {
    if (!count) return;
    const left = held > 0 ? held : Math.max(0, due - Date.now());
    count.textContent = playing && (job || held > 0) ? fmt(D.ui.panelsIn, { n: (left / 1000).toFixed(1) }) : '';
  };
  const paint = (on: boolean) => {
    buttons.forEach((b) => b.setAttribute('aria-pressed', String(on)));
    if (label) label.textContent = on ? D.ui.panelsPause : D.ui.panelsPlay;
    if (bar) bar.hidden = !on;
    clearInterval(ticker);
    if (on) ticker = window.setInterval(tick, 100);
    tick();
  };

  const applySpeed = (fromReader = false) => {
    document.documentElement.style.setProperty('--cp-t', String(beat()));
    if (out) out.textContent = fmt(D.ui.panelsSeconds, { n: human(secs()) });
    try { localStorage.setItem(SPEED, String(secs())); } catch { /* storage may be blocked */ }
    // a pace chosen mid-panel applies to the panel on screen, not only to the next one
    if (fromReader && playing && job && held === 0 && hold > 0) { const fn = job; hold = secs() * 1000; schedule(hold, fn); tick(); }
  };
  if (speed) {
    try { const i = LADDER.indexOf(Number(localStorage.getItem(SPEED))); if (i >= 0) speed.value = String(i); } catch { /* storage may be blocked */ }
    speed.addEventListener('input', () => applySpeed(true));
    applySpeed();
  }

  const stop = () => {
    playing = false; cancel(); paint(false);
    // playback may have wound panels back that the reader is now looking at: give them straight back
    figures.forEach((f) => { const r = f.getBoundingClientRect(); if (r.bottom > 0 && r.top < innerHeight) f.classList.add('in'); });
  };
  // the panel nearest the top of the screen is where the reader is, so playing picks up from there rather than restarting
  const nearest = () => {
    let best = 0, d = Infinity;
    figures.forEach((f, i) => { const y = Math.abs(f.getBoundingClientRect().top - innerHeight * 0.2); if (y < d) { d = y; best = i; } });
    return best;
  };
  const offBy = (f: Element) => { const r = f.getBoundingClientRect(); return Math.abs(r.top + r.height / 2 - innerHeight / 2); };

  // `rewind` is the explicit restart that pressing play means. Mid-run, a panel is only wound back while it is off
  // screen: winding back one the reader can see is a panel blanking out in front of them.
  const go = (i: number, rewind = false) => {
    if (!playing) return;
    if (i >= figures.length) { stop(); return; }
    at = i;
    const f = figures[i];
    const far = offBy(f) > PUT;
    if (!reduceMotion() && (rewind || far)) { f.classList.remove('in'); void f.offsetWidth; }
    if (far) f.scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'center' });
    // the pace is how long a panel is SHOWN. Getting to it is transit, charged to nobody: a panel that had to be
    // scrolled to is read for just as long as one that was already there.
    const settle = far && !reduceMotion() ? SETTLE : 0;
    schedule(settle, () => {
      f.classList.add('in');
      hold = secs() * 1000;
      schedule(hold, () => go(i + 1));
    });
  };
  const next = () => { if (!playing) return; cancel(); go(at + 1, true); };

  if (figures.length > 0 && buttons.length > 0) {
    buttons.forEach((b) => b.addEventListener('click', () => {
      if (playing) { stop(); return; }
      playing = true; paint(true);
      // pressing play starts the show from the panel in front of the reader -- that one and everything ahead of it are
      // wound back to their first beat, so play always means watch this, not carry on from wherever the timer was
      const start = nearest();
      if (!reduceMotion()) figures.slice(start).forEach((f) => f.classList.remove('in'));
      go(start, true);
    }));
    $$('[data-next]').forEach((b) => b.addEventListener('click', next));
    // A scroll is the reader taking over, wherever the pointer happens to be resting -- including over the controls.
    // A touch or a key there is not: it is them working the controls, and Next would stop the comic it just advanced.
    const onControls = (e: Event) => e.target instanceof Element && Boolean(e.target.closest('[data-play],[data-next],[data-speed]'));
    addEventListener('wheel', () => { if (playing) stop(); }, { passive: true });
    addEventListener('touchstart', (e) => { if (playing && !onControls(e)) stop(); }, { passive: true });
    addEventListener('keydown', (e) => { if (playing && !onControls(e)) stop(); });
    // a tab the reader has left is not a tab they are reading: the count stops where it is and goes on from there
    document.addEventListener('visibilitychange', () => {
      if (!playing) return;
      if (document.hidden) { if (job) { held = Math.max(0, due - Date.now()); clearTimeout(timer); } clearInterval(ticker); }
      else { if (job && held > 0) { const fn = job; schedule(held, fn); } held = 0; ticker = window.setInterval(tick, 100); tick(); }
    });
  }
}
