// The origin and base of THIS build, for text that leaves the site: a prompt a reader pastes into their agent, the
// /llms.txt digest, the pillar and checks files. Those need absolute links, and they must point at the deploy that
// served them (production, a preview, a sub-path), never at a host written down here. In order:
//   1. the flags Astro was started with (`astro build --site … --base …`, as .github/workflows/pages.yml and
//      scripts/verify-base-path.mjs do);
//   2. Vercel's own variables: the production domain on production, else the branch or deployment URL;
//   3. otherwise a local build, served at its own root by `astro preview` and the e2e server.
// Plain JS: astro.config.mjs and the rehype plugin import it too, before Astro has resolved its config.
const argv = process.argv;
const flag = (n) => { const i = argv.indexOf(`--${n}`); if (i > 0 && argv[i + 1]) return argv[i + 1]; return argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3) ?? null; };
const env = process.env;
const vercel = env.VERCEL_ENV === 'production' && env.VERCEL_PROJECT_PRODUCTION_URL ? env.VERCEL_PROJECT_PRODUCTION_URL : env.VERCEL_BRANCH_URL || env.VERCEL_URL;
export const PUBLIC_SITE = (flag('site') || (vercel ? `https://${vercel}` : 'http://localhost:4321')).replace(/\/$/, '');
export const PUBLIC_BASE = ('/' + (flag('base') || '/').replace(/^\/+|\/+$/g, '')).replace(/^\/$/, '');
/** @param {string} path a site path starting with "/" */
export const publicUrl = (path) => `${PUBLIC_SITE}${PUBLIC_BASE}${path}`;
