# Lean Agentic site

A bilingual (English and Latin American Spanish) reference guide of 26 pillars for building software with AI agents. One content set, rendered three ways.

## The four views

- **`/plain/`**: the dense reference. No decoration, a light/dark switch.
- **`/guide/`**: an annotated reading design covering all 26 pillars. Its hand-drawn decoration is a separate, removable layer.
- **`/story/`**: the life of one change, from idea to production, told as twelve chapters in five zones (Frame, Build, Deliver, Learn, Grow). A pillar opens in the Story's own reading drawer; no link leaves the page. Three interchangeable looks (Night desk, Newspaper, Comic) share the same underlying structure.

**`/method/`**, the default view, is the map above the other three: the whole method on one page, from the Lean Agile side (what agents change, Lean Agile translated, where every fact lives, the flow of one change, team visibility, the principles, the adoption tiers). Its copy is `content/data/method.yaml`; pillar names, principles and tiers come from the shared content, and every pillar chip opens that pillar in the Guide. A pillar chip there opens the pillar in the Guide, which then shows a "Back to the method" box in its top-left corner that returns the reader to the same place on the Method page. It is first in every view switch, and its Spanish copy is `content/es/data/method.yaml`.

`/` opens whichever view you used last (Method by default). The header switch keeps your current pillar when you change view.

**Spanish** (Latin American) lives under `/es/method/`, `/es/plain/`, `/es/guide/` and `/es/story/`: all 26 pillars, the method page, the story and the site text are translated, awaiting a native review. Anything untranslated falls back to English and is tagged.

## Quick start

```bash
nvm use          # Node 24, pinned in .nvmrc (CI uses the same file)
pnpm install
pnpm dev          # http://localhost:4321
pnpm build
pnpm validate     # the one gate: types, i18n, story, build, e2e, flourish removable, base path
```

### What `pnpm validate` checks, in order

Stops at the first failure:

1. `astro check` — types and the content schema.
2. `verify-i18n` — the Spanish content matches the English content's structure.
3. `verify-story` — every pillar is the subject of exactly one chapter in the Story, and its prose invents no numbers.
4. `astro build`.
5. `e2e` — drives your installed Chrome (no browser download); every view loads with zero console errors and every interaction works.
6. `verify-flourish-removable` — the Guide still builds as a standard page with its decoration layer deleted.
7. `verify-base-path` — a build under a sub-path (as on a GitHub project site) has no broken or base-less link.

## Repository layout

```
content/                THE SOURCE OF TRUTH (edit these)
  pillars/NN-id.mdx      frontmatter + body prose
  details/NN-id.mdx      the folded detail (templates, tables, diagrams)
  pages/problem.mdx      the one prose page
  data/*.yaml            site copy, the method page, pains, tours, checklist, principles, glance, sources, hook walkthrough, guide copy, story
  es/                     Spanish overlay: pillars/, details/, pages/, data/ (only translated fields; the rest falls back to English)
src/
  content.config.ts       schema: every pillar is validated at build
  i18n/                   language tables and formatting helpers for the site chrome
  layouts/                the shared document shell
  lib/                    data loading and shared view logic
  plugins/                rehype plugins: code folds, the detail outline, external-link handling
  components/content/     Box, Columns, Note, Flow, Orchestrator, Tree, Anti… (usable in MDX without importing)
  renderers/plain|guide|story/  the page renderers; none owns any pillar text
  pages/                  Astro routes, including the `es/` mirror
  styles/                 tokens.plain|guide|story.css, content.css (shared), plain.css, guide.css, story.css, story.looks.css, flourish.css
  scripts/                behaviour: common, scorecard, plain, guide, sheet, story, flourish
scripts/                  verify-i18n, verify-story, i18n-skeleton, i18n-assemble, i18n-stamp, e2e, verify-flourish-removable, verify-base-path
```

### Writing a pillar

Frontmatter (validated): `id, n, order, tier, tierLabel, name, short, blurb, rule, goal, why?, sources, detailLabel?, guide?`. The **rule** is the one-sentence claim (lead line in the Guide, summary in Plain). The **goal** is the end state the pillar exists to reach: one sentence, no imperative verb, no factual claim the pillar doesn't already source (20 to 160 characters, enforced).

The body is markdown. Heavy material (templates, tables, diagrams) goes in the matching `details/NN-id.mdx` file, which each view folds differently. Cross-references are plain `[hooks](#hooks)` links; the Guide intercepts them for a peek beside the sentence, Plain shows the same peek in a side panel.

Components available in MDX without importing: `<Box k="…" title="…">`, `<Columns n={2|3}>`, `<Note>`, `<Small>`, `<Pill kind="gate|rule|ok">`, `<Flow>`, `<Layers><Layer>`, `<Orchestrator>`, `<Tree><Level>`, `<Antipatterns><Anti>`, `<Example><Eg>`, `<HookWalkthrough />`. Tables are ordinary GFM tables.

## The Spanish edition

Spanish text lives in `content/es/`, as overlay files: each holds only the fields that are actually translated (a pillar, a detail, a data file). Anything an overlay doesn't supply falls back to the English original, so a partially translated pillar never shows a blank field.

```bash
pnpm i18n         # checks the Spanish overlays against the English structure
pnpm i18n:stamp   # records that a file has been reviewed
```

The Spanish content is complete (all 26 pillars, their details, and the site chrome) but has not had a native review yet.

## Notes for maintainers

- **Astro 7** ships a new default Markdown processor. This project uses the unified one (`@astrojs/markdown-remark`) so the rehype plugins in `src/plugins/rehype.mjs` (code folds, the detail outline, external links) run. `smartypants` is off so text stays byte-faithful.
- TypeScript is pinned to 6.x because `astro check` does not support 7.x yet.
