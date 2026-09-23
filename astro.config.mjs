import { defineConfig } from 'astro/config';
import mdx from '@astrojs/mdx';
import { unified } from '@astrojs/markdown-remark';
import { rehypeCodeFolds, rehypeDetailOutline, rehypeExternalLinks } from './src/plugins/rehype.mjs';

export default defineConfig({
  integrations: [mdx()],
  build: { format: 'directory' },
  devToolbar: { enabled: false },
  vite: {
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
