// The reader's desk: the side panel both reading views mount (src/components/Desk.astro). This file owns only the
// shell -- open/close, the two tabs, the count badge, focus. What goes INTO a pane is annotate.ts (notes) and
// ask.ts (ask); they get the pane element from here and never touch the shell's markup.
import { $$, $1 } from './common';

export type Tab = 'notes' | 'ask';
export interface Desk {
  el: HTMLElement;
  pane(tab: Tab): HTMLElement;
  open(tab?: Tab): void;
  close(): void;
  toggle(): void;
  isOpen(): boolean;
  current(): Tab;
  /** Badge on the opener and on the Notes tab. */
  setCount(n: number): void;
  /** Called every time `tab` becomes the visible one (including when open() lands on it). */
  onTab(tab: Tab, fn: () => void): void;
}

export function initDesk(): Desk | null {
  const el = $1('[data-desk]'); if (!el) return null;
  const openers = $$('[data-desk-open]');
  const tabs = $$<HTMLButtonElement>('[data-desk-tab]', el);
  const panes = $$('[data-desk-pane]', el);
  const listeners: Record<Tab, (() => void)[]> = { notes: [], ask: [] };
  let tab: Tab = 'notes'; let lastFocus: HTMLElement | null = null;

  const pane = (t: Tab) => panes.find((p) => p.dataset.deskPane === t)!;
  const show = (t: Tab) => {
    tab = t;
    tabs.forEach((b) => { const on = b.dataset.deskTab === t; b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1; });
    panes.forEach((p) => { p.hidden = p.dataset.deskPane !== t; });
    listeners[t].forEach((f) => f());
  };
  const isOpen = () => !el.hidden;
  const open = (t: Tab = tab) => {
    if (!isOpen()) { lastFocus = document.activeElement as HTMLElement | null; el.hidden = false; document.documentElement.setAttribute('data-desk-state', 'open'); }
    openers.forEach((b) => b.setAttribute('aria-expanded', 'true'));
    show(t);
    tabs.find((b) => b.dataset.deskTab === t)?.focus();
  };
  const close = () => {
    if (!isOpen()) return;
    el.hidden = true; document.documentElement.removeAttribute('data-desk-state');
    openers.forEach((b) => b.setAttribute('aria-expanded', 'false'));
    (lastFocus ?? openers[0])?.focus?.(); lastFocus = null;
  };

  openers.forEach((b) => { b.hidden = false; b.setAttribute('aria-expanded', 'false'); b.addEventListener('click', () => (isOpen() ? close() : open())); });
  $$('[data-desk-close]', el).forEach((b) => b.addEventListener('click', close));
  tabs.forEach((b, i) => {
    b.addEventListener('click', () => show(b.dataset.deskTab as Tab));
    b.addEventListener('keydown', (e) => { // roving tabs: arrows move, Home/End jump
      const n = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : -1;
      if (n < 0 && e.key !== 'ArrowLeft') return; e.preventDefault();
      const t = tabs[(n + tabs.length) % tabs.length]; t.focus(); show(t.dataset.deskTab as Tab);
    });
  });
  el.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } });

  const setCount = (n: number) => $$('[data-desk-count]').forEach((s) => { s.textContent = String(n); s.toggleAttribute('data-zero', n === 0); });
  setCount(0);

  return {
    el, pane, open, close, isOpen, setCount, current: () => tab,
    toggle: () => (isOpen() ? close() : open()),
    onTab: (t, fn) => { listeners[t].push(fn); if (isOpen() && tab === t) fn(); },
  };
}
