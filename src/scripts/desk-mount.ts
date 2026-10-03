// Wires the desk shell to its two panes. One place, so Plain and Guide mount the same thing the same way:
// notes paint on load (persisted highlights must show before anyone opens the panel), ask loads on first visit
// to its tab (its index and chat code cost nothing to a reader who never asks).
import type { Desk } from './desk';
import { initAnnotate, type AnnotateHooks } from './annotate';

/** Written into #site-data by the renderer as `desk`. */
/** `askEndpoint` is the hosted worker's /ask URL (PUBLIC_ASK_ENDPOINT at build time), or '' when the site runs without one. */
export interface DeskContext { view: 'plain' | 'guide'; locale: 'en' | 'es'; askIndex: string; askEndpoint: string }

export interface DeskHooks {
  pillarName(id: string): string;
  scrollToId(id: string): void;
}

export function mountDesk(desk: Desk | null, ctx: DeskContext, hooks: DeskHooks) {
  if (!desk) return;
  const ann = initAnnotate(desk, ctx, hooks satisfies AnnotateHooks);
  // "Ask about this" from the toolbar opens the Ask tab and dispatches desk:ask in the same tick. On the first visit
  // ask.ts is still being imported, so there is no listener yet: hold the last event and replay it once Ask is up.
  let askReady = false, loading = false, pending: Event | null = null;
  desk.el.addEventListener('desk:ask', (e) => { if (!askReady) { pending = e; e.stopImmediatePropagation(); } }, true);
  desk.onTab('ask', () => {
    if (askReady || loading) return; loading = true;
    import('./ask').then((m) => {
      m.initAsk(desk, ctx, { ...hooks, saveNote: ann.addNote }); askReady = true;
      if (pending) { const d = (pending as CustomEvent).detail; pending = null; desk.el.dispatchEvent(new CustomEvent('desk:ask', { detail: d })); }
    }).catch(() => { loading = false; });
  });
}
