# Publishing to GitHub Pages

The site is fully static (`astro build` writes plain HTML, CSS and JS to `dist/`), so GitHub Pages serves it as is. Nothing in it needs a server. That includes the desk's Ask tab: its index is two static JSON files (`/ask/index.json` and `/es/ask/index.json`) written by `astro build`, and chat sends the reader's own Anthropic key straight from the browser to Anthropic, so the site stays static with no proxy and no secret of its own.

## Repository setting to flip

In the repository: **Settings → Pages → Build and deployment → Source: GitHub Actions.** That is the only setting to change by hand. Every push to `main` then runs [`.github/workflows/pages.yml`](../.github/workflows/pages.yml).

## What the workflow does

1. **validate:** `pnpm install --frozen-lockfile` then `pnpm validate` — translations and story first (they need no build), then the build, then one parallel pool for everything else: types, browser tests in the runner's Chrome, and the flourish, base-path and overview-guard checks. Node 24. A red anywhere stops the deploy.
2. **build:** `astro build --site "$PAGES_SITE" --base "$PAGES_BASE"` via the official `withastro/action`, uploaded as the Pages artifact.
3. **deploy:** `actions/deploy-pages`.

Each job depends on the previous one (`needs:`), so a failed `validate` blocks `build`, and a failed `build` blocks `deploy`.

## Where it ends up

`PAGES_SITE` and `PAGES_BASE` are computed automatically from the repository name:

| Repository | URL | Base path |
|---|---|---|
| `owner/lean-agentic` (a project site) | `https://owner.github.io/lean-agentic/` | `/lean-agentic` |
| `owner/owner.github.io` (a user site) | `https://owner.github.io/` | `/` |
| any repository with a custom domain | `https://your.domain/` | `/` |

For a custom domain, override the defaults with repository variables (Settings → Secrets and variables → Actions → Variables): `PAGES_SITE=https://your.domain` and `PAGES_BASE=/`, and set the domain under Settings → Pages.

English is at the root of the site (`/guide/`, `/plain/`) and Spanish under `/es/`. `/` redirects to the view and language you used last. Unknown addresses get `404.html`, in both languages.

## What "the base path" means for the code

On a project site every URL must start with `/lean-agentic/`, not `/`. The places that would otherwise assume the root (the view and language links, the redirect pages, and the URL of the Ask index that each reading view writes into `#site-data` as `desk.askIndex`) read `import.meta.env.BASE_URL` instead of hard-coding `/`. `pnpm base` (`scripts/verify-base-path.mjs`) proves this: it builds a copy of the site with `--base /lean-agentic` and checks that every root-relative link, script, stylesheet, font and redirect carries the base and points at a file that actually exists in the build output. It fails the moment a hard-coded `/plain/`-style path sneaks in, and it runs as part of `pnpm validate`.

Try a project-site build by hand:

```bash
pnpm exec astro build --site https://owner.github.io --base /lean-agentic && pnpm preview
```

then open `http://localhost:4321/lean-agentic/`.
