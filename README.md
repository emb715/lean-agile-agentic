# Lean Agentic site

A bilingual (English and Latin American Spanish) reference guide of 26 pillars for building software with AI agents. One content set, rendered three ways.

## The four views

- **`/overview/`**: the home and the short version: what the method is, what applying the pillars yields, one highlight per seat on the team, and the ways into the guide. Its copy is `content/data/overview.yaml`.
- **`/plain/`**: the dense reference. No decoration, a light/dark switch.
- **`/guide/`**: an annotated reading design covering all 26 pillars. Its hand-drawn decoration is a separate, removable layer.
- **`/story/`**: the life of one change, from idea to production, told as twelve chapters in five zones (Frame, Build, Deliver, Learn, Grow). A pillar opens in the Story's own reading drawer; no link leaves the page. Three interchangeable looks share the same underlying structure, and each has an address: `/story/` is the night desk, `/story/newspaper/` and `/story/comic/` are the other two. The look toggle still swaps looks in place, and rewrites the address to match. The comic look adds a drawn panel to every chapter.
  - **`/story/panels/`**: the comic cut — the cover and the twelve panels on their own, each with its chapter one link away. The drawings are CSS, not images: a panel is one 800×450 stage scaled to the width it is given, hidden from assistive technology, and every line inside one is repeated as real text underneath. Panel prose is `content/data/panels.yaml` (`content/es/data/panels.yaml` in Spanish); the drawings live in `src/renderers/story/comic/`. That file also carries one colour palette per cast member, so picking another team repaints the agent and its three teammates — four custom properties, set server-side for the first cast and rewritten by the cast switcher.

**`/method/`** is the map above the other views: the whole method on one page, from the Lean Agile side (what agents change, Lean Agile translated, where every fact lives, the flow of one change, team visibility, the principles, the adoption tiers). Its copy is `content/data/method.yaml`; pillar names, principles and tiers come from the shared content, and every pillar chip opens that pillar in the Guide. A pillar chip there opens the pillar in the Guide, which then shows a "Back to the method" box in its top-left corner that returns the reader to the same place on the Method page. It is second in every view switch, and its Spanish copy is `content/es/data/method.yaml`.

**`/plays/<id>/`** is a play: several pillars, one argument, shown rather than argued. The first is `/plays/history/`, History as memory: trunk-based development, commit conventions, issues and ADRs turn the git history into memory an agent can rebuild context from. Every section is a headline and a picture (four lookups compared across two repos, a chain of four links, two short lists, one test to run), never paragraphs. Its copy is `content/data/plays.yaml` (`content/es/data/plays.yaml` in Spanish). A play is not a view and sits in no view switch; every pillar it names links to it under its value card. With no script all four lookups show at once; the script narrows them to one step at a time. **Present** turns the same page into a deck: one section per screen, arrow keys to step, Esc to leave, with speaker notes (`speaker:` in the yaml), off by default and hidden while reading. The page is the deck, so a slide cannot drift from the content.

`/` opens the Overview, and remembers only which language you chose. The header switch keeps your current pillar when you change view.

**Spanish** (Latin American) lives under `/es/overview/`, `/es/method/`, `/es/plain/`, `/es/guide/` and `/es/story/` (with the Story's look routes and `/es/story/panels/` under it): all 26 pillars, the method page, the story, the comic panels and the site text are translated, awaiting a native review. Anything untranslated falls back to English and is tagged.

**The desk** is a side panel on Plain and Guide with two tabs. **Notes**: select any passage and a small toolbar offers to highlight it, write a note on it, or ask about it; there is no "mode" to enter. Notes live in `localStorage` only, with a Markdown export as the way out. A highlight is anchored by its text (the quote, its surrounding words and the nearest id), not by the DOM, so the same note resolves in both views and a content edit that breaks the quote lists it as "not found" instead of dropping it. It is painted with the CSS Custom Highlight API, so no DOM is mutated under the Guide's sheet or the axe scans. **Ask**: search first, chat second: a lexical index of the method, built at build time as one static JSON per language and ranked in the browser with no key; with the reader's own Anthropic key, Claude answers from the passages found and nothing else, and the sources behind the cited pillars are listed, not fetched.

## Quick start

```bash
nvm use          # Node 24, pinned in .nvmrc (CI uses the same file)
pnpm install
pnpm dev          # http://localhost:4321
pnpm build
pnpm validate     # the one gate: i18n, story, build, then everything else in parallel (types, e2e, flourish removable, base path, overview guard)
```

### What `pnpm validate` checks, in order

Three steps, cheapest first, stopping at the first failing step:

1. `preflight` (`pnpm preflight`, ~0.3s) — the gates that read source and need no build at all, run together so all three report:
   - `verify-i18n` — the Spanish content matches the English content's structure, and no translation was made from an older English version.
   - `verify-story` — every pillar is the subject of exactly one chapter in the Story, its prose invents no numbers, and the comic draws every chapter once, in the same order.
   - `verify-content` — the contracts that span more than one file: every pillar carries the fields all five views render (including the `guide` block the Guide's annotation layer needs), every `guide.mark` is a literal slice of its own language's `rule`, every pillar is sourced or labelled as the guide's own, the themes and the glance table each account for every pillar exactly once, every cross-reference resolves, and every English data file has a Spanish overlay.
2. `astro build`.
3. `e2e` (`pnpm e2e`) — everything else, as a pool of ~24 independent tasks grouped into domains (`node scripts/e2e.mjs --list`). One read-only snapshot of `dist/`, then as many lanes at a time as the machine has cores, each lane its own process with its own server and its own Chrome (your installed one; no browser download). Unlike steps 1–2 this does **not** stop at the first failure: every task runs, every failure is reported, and each lane prints its verdict the moment it lands rather than waiting for the slowest one.
   - `types` — `astro check`, types and the content schema. A task and not a step of its own, because it needs neither the browser nor the built site, so in the pool it costs nothing; it is started first so a type error is the first thing you hear.
   - one or more tasks per view (`plain`, `guide`, `story`, `method`, `overview`) — the page loads with zero console errors, every interaction works, no sideways scroll at phone width, no serious axe violation, in both languages.
   - `desk` (`desk-plain`, `desk-guide`) — the reader's desk on both reading views, in both languages: the panel stays closed until opened, selecting text in a rule shows the toolbar, a highlight is stored as schema v1, painted again after a reload and found by "Go to it", a changed quote is listed as not found, the export is a Markdown download, a note keeps its words, "Clear all" asks first, the Ask tab fetches this language's index with a 200 and "validate" returns a hit linking to the Gates pillar, "Ask about this" seeds the question, axe passes with the panel open, and the panel adds no sideways scroll at phone width.
   - `verify` — `base-path` (a build under a sub-path, as on a GitHub project site, has no broken or base-less link), `flourish` (the Guide still builds as a standard page with its decoration layer deleted) and `ov-break-1..4` (the Overview hero's build-time guard rejects a bad split — 14 cases, each its own build, so it runs as four shards).

Iterating on one view: `node scripts/e2e.mjs --domain overview` (or `--task story-en`) runs that subset only; add `--bail` to stop as soon as something fails. `--lanes N` overrides how many run at once.

CI (`.github/workflows/pages.yml`) runs the same three stages: preflight and the build on one runner, then the e2e pool across several runners at once, one per group (`node scripts/e2e.mjs --group <id>`; the groups are declared in `e2e.mjs` and the workflow asks for them with `--plan`, so it never names a task), then the deploy. See `docs/publishing.md`.

## Repository layout

```
content/                THE SOURCE OF TRUTH (edit these)
  pillars/NN-id.mdx      frontmatter + body prose
  details/NN-id.mdx      the folded detail (templates, tables, diagrams)
  pages/problem.mdx      the one prose page
  data/*.yaml            site copy, the method page, pains, tours, checklist, principles, glance, sources, hook walkthrough, guide copy, story, comic panels
  es/                     Spanish overlay: pillars/, details/, pages/, data/ (only translated fields; the rest falls back to English)
src/
  content.config.ts       schema: every pillar is validated at build
  i18n/                   language tables and formatting helpers for the site chrome
  layouts/                the shared document shell
  lib/                    data loading and shared view logic
  plugins/                rehype plugins: code folds, the detail outline, external-link handling
  components/content/     Box, Columns, Note, Flow, Orchestrator, Tree, Anti… (usable in MDX without importing)
  renderers/plain|guide|story/  the page renderers; none owns any pillar text
  renderers/story/comic/  the comic panels: one component per chapter, drawn in CSS, and the robot that appears in them
  pages/                  Astro routes, including the `es/` mirror
  styles/                 tokens.plain|guide|story.css, content.css (shared), plain.css, guide.css, story.css, story.looks.css, comic.css, flourish.css
  scripts/                behaviour: common, scorecard, plain, guide, sheet, story, panels, flourish
scripts/                  preflight (verify-i18n, verify-story, verify-content), e2e (the task pool), project-copy (shared by the gates that build a copy), verify-base-path, verify-flourish-removable, verify-overview-break, i18n-skeleton, i18n-assemble, i18n-stamp
```

### Writing a pillar

Frontmatter (validated): `id, n, order, tier, tierLabel, name, short, blurb, rule, goal, why?, sources, detailLabel?, value?, guide?`. The **rule** is the one-sentence claim (lead line in the Guide, summary in Plain). The **goal** is the end state the pillar exists to reach: one sentence, no imperative verb, no factual claim the pillar doesn't already source (20 to 160 characters, enforced). The **value** card is what the pillar brings, in four short lines (`team`, `agent`, `notice`, `without`): what the team gets, what the agent gets, what you would notice once it works, and what happens without it. It renders under the rule in the Guide and Plain. Every pillar has one, in both languages; each line is 10 to 110 characters (140 in Spanish), and it carries no number outside a `code` span, since it restates the pillar rather than adding a claim (enforced by `verify-content`). The **case** is a worked case: one invented situation (`title`) told without the pillar and with it, as two to four table rows (`k`, `without`, `with`), folded under the body so the pillar stays short to scan.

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
