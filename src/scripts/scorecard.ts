import { $$, $1, uiStrings } from './common';
import { scoreSummary } from '../lib/logic';
import type { Checklist } from '../lib/data';

/** Ticks live in this browser only (localStorage); the server-rendered sample is the fallback. */
export function initScorecard(checklist: Checklist) {
  if (!$1('[data-score]')) return;
  const KEY = checklist.storageKey;
  let ticks = checklist.sample.slice();
  try { const r = localStorage.getItem(KEY); if (r) { const a = JSON.parse(r); if (Array.isArray(a)) ticks = a; } } catch { /* storage may be blocked */ }
  const render = () => {
    const s = scoreSummary(ticks, checklist.items);
    $$<HTMLInputElement>('[data-item]').forEach((c) => { c.checked = ticks.includes(c.dataset.item!); });
    $1('[data-score-done]')!.textContent = String(s.done);
    s.groups.forEach((g) => {
      const bar = $1(`[data-bar="${g.tier}"]`)!;
      ($1('i', bar) as HTMLElement).style.width = `${g.pct}%`; bar.querySelector('em')!.textContent = `${g.done}/${g.total}`;
    });
    $1('[data-score-next]')!.textContent = s.next ? s.next.label : uiStrings().scoreDone;
    $1<HTMLAnchorElement>('[data-score-next-link]')!.href = `#${s.next ? s.next.pillar : 'meta'}`;
  };
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(ticks)); } catch { /* ignore */ } render(); };
  $$<HTMLInputElement>('[data-item]').forEach((c) => c.addEventListener('change', () => {
    ticks = c.checked ? [...ticks, c.dataset.item!] : ticks.filter((k) => k !== c.dataset.item); save();
  }));
  $1('[data-score-reset]')!.addEventListener('click', () => { ticks = []; save(); });
  render();
}
