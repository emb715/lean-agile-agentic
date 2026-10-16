// Pure functions shared by build-time rendering and the browser scripts.
import type { Pain, ChecklistItem, DriftData, DriftLane, FlagData } from './data';
import { fmt, plural } from '../i18n/format';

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

// ---------------------------------------------------------------- the trunk detail's two drawings
// Both are rendered twice: once in the template, so the widget is complete and correct with no script at
// all, and again by the browser when the reader moves the control. ONE function each, so the server and
// the browser cannot draw two different pictures of the same day.

/** One cell of a rail: what to draw in column `day`. `dim` is the future -- it has not happened yet.
 *  `fork` and `merge` are where a branch's track starts and stops, which is what makes five short-lived
 *  slices read as five and not as one unbroken line. */
export type RailCell = 'none' | 'dim' | 'on' | 'fork' | 'merge' | 'tag' | 'fix';
export interface LaneState {
  main: RailCell[]; branch: RailCell[]; release: RailCell[];
  /** Days the current slice has been open, the lines piled up in it, and the day it merges. */
  age: number; lines: number; merge: number;
  /** Commits landed on main since this slice forked that it has not merged with. Zero on the day it merges. */
  behind: number;
  merged: boolean;
}

/** Where a lane stands on `day`, with the release lane drawn only when the branch variant is chosen. */
export function driftAt(d: DriftData, lane: DriftLane, day: number, mode?: { lane?: string; cut?: number; fixes?: number[] }): LaneState {
  const slice = lane.slices.find(([a, b]) => day >= a && day <= b) ?? lane.slices[lane.slices.length - 1];
  const [from, to] = slice;
  const merged = day >= to;
  const age = Math.min(day, to) - from + 1;
  const ends = new Set(lane.slices.map(([, b]) => b));
  const cells = (f: (i: number) => RailCell) => Array.from({ length: d.days }, (_, k) => f(k + 1));
  const releaseLane = mode?.lane && mode.cut
    ? cells((i) => i < mode.cut! ? 'none' : i > day ? 'none' : mode.fixes?.includes(i) ? 'fix' : i === mode.cut ? 'tag' : 'on')
    : cells(() => 'none');
  return {
    main: cells((i) => i > day ? 'dim' : ends.has(i) ? 'merge' : 'on'),
    branch: cells((i) => {
      const s = lane.slices.find(([a, b]) => i >= a && i <= b);
      if (!s || i > day) return 'none';
      return i === s[1] ? 'merge' : i === s[0] ? 'fork' : 'on';
    }),
    release: releaseLane,
    age,
    lines: age * d.linesPerDay,
    merge: to,
    behind: merged ? 0 : (day - from) * d.mainPerDay,
    merged,
  };
}

const DAY = 86_400_000;
const parseDay = (s: string) => Date.parse(`${s}T00:00:00Z`);
export const addDays = (s: string, n: number) => new Date(parseDay(s) + n * DAY).toISOString().slice(0, 10);

export interface FlagState { id: string; typeLabel: string; owner: string; expires?: string; kept: boolean; days: number; expired: boolean }
/** The flags on `today + offset` days, and what scripts/flag-expiry.sh would print on that date.
 *  Kill switches and permission flags are kept on purpose, so they are never counted as expired --
 *  the same exception the script makes, for the same reason. */
export function flagsAt(d: FlagData, offset: number) {
  const today = addDays(d.today, offset);
  const rows: FlagState[] = d.flags.map((f) => {
    const kept = f.type === 'kill_switch' || f.type === 'permission';
    const days = f.expires ? Math.round((parseDay(f.expires) - parseDay(today)) / DAY) : 0;
    return { id: f.id, typeLabel: f.typeLabel, owner: f.owner, expires: f.expires, kept, days, expired: !kept && (!f.expires || days < 0) };
  });
  return { today, rows, expired: rows.filter((r) => r.expired) };
}

/** The line under a lane's rails. Rendered by the template and rewritten by the slider, from here.
 *  `{d}` is how long the slice has been open and `{day}` is the day it merged -- two different numbers,
 *  which is why the open and done strings each take the one they mean. */
export const driftStat = (lane: DriftLane, s: LaneState, locale: string) =>
  fmt(s.merged ? lane.done : lane.open, { d: s.age, day: s.merge, n: s.lines.toLocaleString(locale) });

/** How much of a month this flag has left, as a percentage. Past its date it fills, in the warning colour. */
export const flagLife = (r: FlagState) => r.kept ? 0 : r.days < 0 ? 100 : Math.min(100, Math.round((r.days / 30) * 100));
export const flagRemaining = (u: Record<string, string>, r: FlagState) =>
  r.kept ? u.flagKept : r.days > 0 ? fmt(u.flagLeft, { n: r.days }) : r.days === 0 ? u.flagDue : fmt(u.flagOver, { n: -r.days });

/** What the gate prints on that date -- the script's own lines, in its own English, in every locale. */
export const flagOutput = (u: Record<string, string>, d: FlagData, expired: FlagState[]) => [
  ...(expired.length === 0
    ? [d.gate.pass]
    : [d.gate.fail, ...expired.map((r) => fmt(d.gate.line, { id: r.id, expires: r.expires ?? d.gate.noDate, owner: r.owner }))]),
  fmt(u.flagExit, { n: expired.length ? 1 : 0 }),
].join('\n');

export function scoreSummary(ticks: string[], items: ChecklistItem[]) {
  const groups = [0, 1, 2, 3].map((t) => {
    const all = items.filter((x) => x.tier === t);
    const done = all.filter((x) => ticks.includes(x.id)).length;
    return { tier: t, done, total: all.length, pct: Math.round((done / all.length) * 100) };
  });
  const next = items.find((x) => !ticks.includes(x.id));
  return { groups, done: ticks.length, total: items.length, next };
}
