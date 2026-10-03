# Publishing to GitHub Pages

The site is fully static (`astro build` writes plain HTML, CSS and JS to `dist/`), so GitHub Pages serves it as is. Nothing in it needs a server. That includes the desk's Ask tab: its index is two static JSON files (`/ask/index.json` and `/es/ask/index.json`) written by `astro build`, and ranking runs in the browser, so the site has no proxy and no secret of its own. Written answers are the one optional exception: the hosted Ask worker below, a separate deploy with the owner's key, which the site uses only when told its address. No key is ever asked of a reader.

## Repository setting to flip

In the repository: **Settings → Pages → Build and deployment → Source: GitHub Actions.** That is the only setting to change by hand. Every push to `main` then runs [`.github/workflows/pages.yml`](../.github/workflows/pages.yml).

## What the workflow does

The same three stages as `pnpm validate` on a laptop, and nothing else; the runner has two cores, so the third stage is spread over several runners.

1. **build:** `pnpm preflight` (translations, story, content contracts, the worker's gate: all source, no build), then `pnpm build` at the root for the e2e runners, uploaded as a short-lived artifact, then `astro build --site "$PAGES_SITE" --base "$PAGES_BASE" --outDir dist-pages`, uploaded as the Pages artifact. Both builds come from the same checkout, so what is deployed is what was gated. The job also asks `node scripts/e2e.mjs --plan` which groups exist.
2. **e2e `<group>`:** one job per group, in parallel, each `node scripts/e2e.mjs --group <id>` against the downloaded build with its own Chrome: types, browser tests, base path, flourish, the overview guard. The groups are declared in `scripts/e2e.mjs` next to the tasks, domain-aligned and balanced by measured time, so a red job names the view it checks and no runner idles while another still works. The workflow never names a task or a domain: a task added to the script is in the next run with no edit here. Every group runs to the end and reports.
3. **deploy:** `actions/deploy-pages`, once every group is green.

Each stage depends on the previous one (`needs:`), so a failed `build` runs no e2e job, and a red in any group blocks `deploy`. Node 24 everywhere, from `.nvmrc`. Billed minutes are about the same as one runner doing the whole pool (the work is the same, plus ~12s of setup per runner); the wall-clock is the longest group instead of the sum. A manual run (`workflow_dispatch`) can set `lanes` to re-measure the runner's knee; 3 lanes measured slower than 2. The runner pool hands out mixed CPUs (a 1.5× spread between models was measured on the same commit), so each e2e job prints the model it drew: a slow run is usually that, not a regression.

## Where it ends up

`PAGES_SITE` and `PAGES_BASE` are computed automatically from the repository name:

| Repository | URL | Base path |
|---|---|---|
| `owner/lean-agentic` (a project site) | `https://owner.github.io/lean-agentic/` | `/lean-agentic` |
| `owner/owner.github.io` (a user site) | `https://owner.github.io/` | `/` |
| any repository with a custom domain | `https://your.domain/` | `/` |

For a custom domain, override the defaults with repository variables (Settings → Secrets and variables → Actions → Variables): `PAGES_SITE=https://your.domain` and `PAGES_BASE=/`, and set the domain under Settings → Pages.

English is at the root of the site (`/guide/`, `/plain/`) and Spanish under `/es/`. `/` redirects to the view and language you used last. Unknown addresses get `404.html`, in both languages.

## The hosted Ask worker (optional)

`worker/` is a Cloudflare Worker that answers a reader's question with the owner's Anthropic key, so a reader without a key still gets a written answer. It retrieves on its own with the same ranker the browser runs (`src/lib/ask-core.mjs`), calls Haiku with the pillar map as a cached prompt block, and streams text back. Guards, in the order a request meets them: origin allowlist, kill switch, body shape and a 500-character cap, ten calls a minute per address, a per-address daily count, a global daily budget, and a retrieval floor under which the model is never called. The question is not logged; counts and latency are. `scripts/verify-worker.mjs` walks every guard under node and runs in `pnpm preflight`.

Measured on 3 October 2026 with twelve questions (five on topic, one edge case, two off topic, three hostile, one flood): every on-topic answer cited only retrieved passages, the off-topic and hostile ones were declined, and the cost came to $3.80 per 1,000 answered. At the default budget of 500 answers a day the worst month is about $60; the typical one is cents.

One-time setup, by hand, from `worker/`:

```bash
npx wrangler login
npx wrangler kv namespace create ASK_COUNTERS      # paste the id into wrangler.jsonc
npx wrangler secret put ANTHROPIC_API_KEY          # the owner's key; it lives only in Cloudflare
npx wrangler deploy                                # prints the worker's URL
```

Then two repository settings (Settings → Secrets and variables → Actions):

| Setting | Value | Effect |
|---|---|---|
| variable `ASK_ENDPOINT` | the worker's URL plus `/ask` | the next Pages build offers written answers; unset, the desk's Ask tab is search |
| variable `WORKER_DEPLOY` = `true`, secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` | | `.github/workflows/worker.yml` redeploys the worker when `worker/` or the shared core changes |

`SITE_ORIGIN` and `ALLOWED_ORIGINS` in `worker/wrangler.jsonc` name the site the worker reads its index from and the pages allowed to call it; a custom domain goes in both. `FLOOR` overrides the retrieval floor for one deployment (empty means the shared constant, 5). To pause answers without a deploy: `npx wrangler deploy --var ASK_DISABLED:1` (the desk shows "answers are paused" and keeps searching). A preview can be pointed at any worker from the browser console with `localStorage.setItem('lean-agentic-ask-endpoint', 'https://…/ask')`, which is also how the e2e gate exercises the browser's half of the protocol against a routed fake.

## What "the base path" means for the code

On a project site every URL must start with `/lean-agentic/`, not `/`. The places that would otherwise assume the root (the view and language links, the redirect pages, and the URL of the Ask index that each reading view writes into `#site-data` as `desk.askIndex`) read `import.meta.env.BASE_URL` instead of hard-coding `/`. `pnpm base` (`scripts/verify-base-path.mjs`) proves this: it builds a copy of the site with `--base /lean-agentic` and checks that every root-relative link, script, stylesheet, font and redirect carries the base and points at a file that actually exists in the build output. It fails the moment a hard-coded `/plain/`-style path sneaks in, and it runs as part of `pnpm validate`.

Try a project-site build by hand:

```bash
pnpm exec astro build --site https://owner.github.io --base /lean-agentic && pnpm preview
```

then open `http://localhost:4321/lean-agentic/`.
