// The decoration layer's behaviour: staged reveal of spreads and the brief "spotlight" after a jump.
// Only runs when <html data-flourish="on"> and the reader has not asked for reduced motion.
import { $$, reduceMotion } from './common';

export const isOn = () => document.documentElement.dataset.flourish === 'on';
const animated = () => isOn() && !reduceMotion() && 'IntersectionObserver' in window;
const spreads = () => $$('[data-spread]');
const beats = (sp: HTMLElement) => [1, 2, 3].map((n) => $$(`[data-beat="${n}"]`, sp)).filter((b) => b.length);

function stage(sp: HTMLElement, hide: boolean) {
  beats(sp).forEach((b, i) => b.forEach((el) => {
    el.style.transition = 'opacity .42s ease,transform .42s ease';
    el.style.transitionDelay = hide ? '0ms' : `${i * 90}ms`;
    el.style.opacity = hide ? '0' : '1';
    el.style.transform = hide ? 'translateY(9px)' : 'none';
  }));
}
function clear(sp: HTMLElement) {
  sp.removeAttribute('data-staged');
  sp.style.opacity = ''; sp.style.transform = '';
  beats(sp).forEach((b) => b.forEach((el) => { el.style.transition = ''; el.style.transitionDelay = ''; el.style.opacity = ''; el.style.transform = ''; }));
}
export function show(sp: HTMLElement) {
  if (sp.hasAttribute('data-staged')) { stage(sp, false); sp.removeAttribute('data-staged'); }
  sp.style.opacity = '1'; sp.style.transform = 'none';
}
export function sweep() {
  const h = innerHeight;
  $$('[data-spread][data-staged]').forEach((e) => { if (e.getBoundingClientRect().top < h - 40) show(e); });
}
let queued = 0;
export const sweepSoon = () => { if (queued) return; queued = requestAnimationFrame(() => { queued = 0; sweep(); }); };

let wired = false;
/** (Re)apply the current flourish setting to the spreads. Safe to call whenever it changes. */
export function apply() {
  if (!animated()) { spreads().forEach(clear); return; }
  spreads().forEach((e) => {
    if (e.hidden || e.getBoundingClientRect().top < innerHeight - 80) return;
    stage(e, true); e.setAttribute('data-staged', '1');
  });
  sweep();
  if (!wired) { wired = true; addEventListener('scroll', sweepSoon, { passive: true }); addEventListener('resize', sweepSoon); }
}

let spotTimer: number | undefined;
export function spotlight(id: string) {
  if (!animated()) return;
  const all = spreads();
  all.forEach((e) => { e.style.opacity = e.id === id ? '1' : '0.32'; e.style.transform = 'none'; });
  clearTimeout(spotTimer);
  spotTimer = window.setTimeout(() => { all.forEach((e) => { e.style.opacity = '1'; }); }, 1000);
}
