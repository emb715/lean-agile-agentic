// Pure functions shared by build-time rendering and the browser scripts.
import type { Pain, ChecklistItem } from './data';
import { plural } from '../i18n/format';

export interface PillarLite { id: string; short: string; blurb: string; tier: number }

/** Rank pillars for the ticked pains: most pains fixed first, then lower tier, then document order. (Same rule as Baseline v2.) */
export function rankPillars(selected: string[], pains: Pain[], index: Record<string, PillarLite>, order: string[]) {
  const score: Record<string, number> = {};
  pains.filter((p) => selected.includes(p.id)).forEach((p) => p.pillars.forEach((id) => { score[id] = (score[id] || 0) + 1; }));
  const ids = Object.keys(score).sort((a, b) =>
    score[b] - score[a] || index[a].tier - index[b].tier || order.indexOf(a) - order.indexOf(b));
  return ids.map((id) => ({ ...index[id], score: score[id] }));
}

export const pickSummary = (ui: Record<string, string>, nPains: number, nPillars: number) =>
  nPains ? plural(ui, 'picksSummary', nPains, { m: nPillars }) : ui.picksNone;

export function scoreSummary(ticks: string[], items: ChecklistItem[]) {
  const groups = [0, 1, 2, 3].map((t) => {
    const all = items.filter((x) => x.tier === t);
    const done = all.filter((x) => ticks.includes(x.id)).length;
    return { tier: t, done, total: all.length, pct: Math.round((done / all.length) * 100) };
  });
  const next = items.find((x) => !ticks.includes(x.id));
  return { groups, done: ticks.length, total: items.length, next };
}
