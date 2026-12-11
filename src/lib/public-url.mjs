// Where the live guide is, for text that leaves the site: a prompt a reader pastes into their agent, or the
// /llms.txt digest an agent fetches. Those need absolute links. CI builds the Pages copy with PAGES_SITE and
// PAGES_BASE set (.github/workflows/pages.yml); any other build (local, a preview) links to the public site,
// so a copied link always works. Plain JS: the rehype plugin in astro.config.mjs imports it too.
export const PUBLIC_SITE = (process.env.PAGES_SITE || 'https://emb715.github.io').replace(/\/$/, '');
export const PUBLIC_BASE = (process.env.PAGES_BASE || '/lean-agile-agentic').replace(/\/$/, '');
/** @param {string} path a site path starting with "/" */
export const publicUrl = (path) => `${PUBLIC_SITE}${PUBLIC_BASE}${path}`;
