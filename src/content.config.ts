import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';
import { z } from 'astro/zod';

const link = z.object({ label: z.string(), url: z.url() });

// What a pillar brings, in four short lines a reader can take to their team: what the team gets, what the agent gets,
// what you would notice once it works, and what happens without it. Every pillar carries one, in both languages;
// scripts/verify-content.mjs keeps each line free of numbers the pillar does not source.
const valueLine = z.string().min(10).max(110);
const value = z.object({ team: valueLine, agent: valueLine, notice: valueLine, without: valueLine });
// Spanish runs about a quarter longer than English, so its lines get the same room the goal field gives it.
const valueLineEs = z.string().min(10).max(140);
// A worked case: one invented situation, told both ways in a short table, so a reader sees the pillar change
// something concrete. Rows, not paragraphs: two to four of them, each cell short enough to read at a glance.
const caseOf = (title: number, cell: number) => z.object({
  title: z.string().min(10).max(title),
  rows: z.array(z.object({ k: z.string().max(cell), without: z.string().max(cell), with: z.string().max(cell) })).min(2).max(4),
});
// How an agent checks a pillar in someone's repo (served in /pillars/<id>.md and read by content/prompts/check.md):
// what in a repo shows the pillar is in place, one negative test that stays harmless if the control is missing,
// the evidence that counts as verified, and who decides. Taken from the detail's "Fit, owner & acceptance".
// scripts/verify-content.mjs keeps `negative` off the default branch, force-pushes and production.
const checkOf = (k: number) => z.object({
  signals: z.array(z.string().min(10).max(Math.round(110 * k))).min(1).max(5),
  negative: z.string().min(20).max(Math.round(170 * k)),
  done: z.string().min(20).max(Math.round(170 * k)),
  owner: z.string().min(20).max(Math.round(150 * k)),
  // Who runs the negative test: the agent alone (`observe`, the default), the agent once the owner approves the
  // test setup (`ask`), or a person (`human`), where an agent only reports UNKNOWN and names the owner.
  agent: z.enum(['observe', 'ask', 'human']).optional(),
  // For a `human` check: what the person running it needs, so they don't need the full page. Each step quotes the
  // pillar's detail file (scripts/verify-content.mjs checks that it still does).
  steps: z.array(z.string().min(10).max(Math.round(140 * k))).max(8).optional(),
});
const valueEs = z.object({ team: valueLineEs, agent: valueLineEs, notice: valueLineEs, without: valueLineEs });

// Per-pillar frontmatter: README fields plus a few the real content needed
// (order, short/blurb for lists, badge for the unnumbered decision guide).
const pillars = defineCollection({
  loader: glob({ pattern: '*.mdx', base: './content/pillars', generateId: ({ data }) => String(data.id) }),
  schema: z.object({
    id: z.string(),
    n: z.number().int().optional(),
    badge: z.string().optional(),
    order: z.number().int(),
    tier: z.number().int().min(0).max(3),
    tierLabel: z.string(),
    name: z.string(),
    short: z.string(),
    blurb: z.string(),
    rule: z.string(),
    // The end state the pillar exists to reach: one sentence, no imperative verb, no new factual claim.
    goal: z.string().min(20).max(160),
    why: z.object({ label: z.string(), text: z.string() }).optional(),
    sources: z.array(link),
    detailLabel: z.string().optional(),
    value,
    case: caseOf(90, 70),
    check: checkOf(1),
    // Copy authored only for the Guide (its margin note, wording variants).
    guide: z.object({
      why: z.object({ label: z.string(), text: z.string() }).optional(),
      pointer: z.string().optional(),   // decoration: "the file itself, at the foot"
      mark: z.string().optional(),      // decoration: phrase highlighted in the rule
      fold: z.string().optional(),      // the Guide's title for the folded detail
    }).optional(),
  }),
});

const details = defineCollection({
  loader: glob({ pattern: '*.mdx', base: './content/details', generateId: ({ data }) => String(data.id) }),
  schema: z.object({ id: z.string(), label: z.string().optional() }),
});

const pages = defineCollection({
  loader: glob({ pattern: '*.mdx', base: './content/pages', generateId: ({ data }) => String(data.id) }),
  schema: z.object({ id: z.string(), eyebrow: z.string(), title: z.string(), callout: z.string().optional() }),
});

// Spanish overrides. A file holds only the TRANSLATED text fields of its English counterpart; everything else (ids, order, tier,
// source URLs) is inherited from English. Anything without a Spanish file falls back to English (see lib/site.ts).
// `sourceHash` records which English version the translation was made from; scripts/verify-i18n.mjs fails when they drift.
const guideEs = z.object({
  why: z.object({ label: z.string(), text: z.string() }).optional(),
  pointer: z.string().optional(), mark: z.string().optional(), fold: z.string().optional(),
}).optional();
const pillarsEs = defineCollection({
  loader: glob({ pattern: '*.mdx', base: './content/es/pillars', generateId: ({ data }) => String(data.id) }),
  schema: z.object({
    id: z.string(), sourceHash: z.string(),
    badge: z.string().optional(),
    tierLabel: z.string().optional(), name: z.string(), short: z.string(), blurb: z.string(), rule: z.string(),
    goal: z.string().min(20).max(200),
    why: z.object({ label: z.string(), text: z.string() }).optional(),
    detailLabel: z.string().optional(), value: valueEs, case: caseOf(110, 90), check: checkOf(1.3), guide: guideEs,
  }),
});
const detailsEs = defineCollection({
  loader: glob({ pattern: '*.mdx', base: './content/es/details', generateId: ({ data }) => String(data.id) }),
  schema: z.object({ id: z.string(), sourceHash: z.string(), label: z.string().optional() }),
});
const pagesEs = defineCollection({
  loader: glob({ pattern: '*.mdx', base: './content/es/pages', generateId: ({ data }) => String(data.id) }),
  schema: z.object({ id: z.string(), sourceHash: z.string(), eyebrow: z.string(), title: z.string(), callout: z.string().optional() }),
});

export const collections = { pillars, details, pages, pillarsEs, detailsEs, pagesEs };
