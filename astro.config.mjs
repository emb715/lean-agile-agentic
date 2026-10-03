import { defineConfig } from 'astro/config';
import mdx from '@astrojs/mdx';
import { unified } from '@astrojs/markdown-remark';
import { rehypeCodeFolds, rehypeDetailOutline, rehypeExternalLinks } from './src/plugins/rehype.mjs';

export default defineConfig({
  integrations: [mdx()],
  build: { format: 'directory' },
  devToolbar: { enabled: false },
  // The verify gates build throwaway COPIES of this project that symlink the real node_modules (see
  // scripts/verify-base-path.mjs and friends). Astro's and Vite's caches default to node_modules/.astro and
  // node_modules/.vite, which in a copy resolve through that symlink to the ONE shared pair of directories --
  // so two copies building at once write to the same cache. These two env vars let each gate point its copy at
  // a private cache; nothing in development or CI sets them, so the default is unchanged (undefined means
  // "use the default" to both Astro and Vite).
  cacheDir: process.env.ASTRO_CACHE_DIR,
  vite: {
    cacheDir: process.env.VITE_CACHE_DIR,
    build: {
      rollupOptions: {
        // Astro 7 + Rolldown flag Astro's own `use astro:head-inject` marker on every content entry.
        // None of our content components rely on head injection (all styles are global CSS), so this one
        // known message is dropped; every other warning still prints.
        onwarn(warning, warn) {
          if (warning.code === 'MODULE_LEVEL_DIRECTIVE' && /astro:head-inject/.test(warning.message)) return;
          warn(warning);
        },
      },
    },
  },
  markdown: {
    syntaxHighlight: false, // the design shows plain monospace, no colouring
    processor: unified({
      smartypants: false,   // content is byte-faithful: no curly quotes / dashes
      rehypePlugins: [rehypeCodeFolds, rehypeDetailOutline, rehypeExternalLinks], // order matters: the outline reads the code cards
    }),
  },
});
