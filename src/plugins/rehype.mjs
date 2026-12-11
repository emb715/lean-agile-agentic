// Small rehype plugins for the content pipeline.
//  - rehypeCodeFolds:  fenced code with a `title` becomes an always-visible code card (title bar, Copy, long ones clamp).
//  - rehypeDetailOutline: in details files, gives headings and code cards stable per-pillar ids and records an outline
//    (`file.data.astro.frontmatter.outline`) that renderers use for section chips.
//  - rehypeExternalLinks: http(s) links open in a new tab.
//  - Audit prompts (code titled `prompt: …`) write PAGE_URL for their own pillar's page; rehypeCodeFolds fills it in.
import GithubSlugger from 'github-slugger';

const LONG = 26; // code longer than this many lines is clamped until "Show all"
// The two strings this plugin writes into the page. The locale comes from where the file lives (content/es/... is Spanish).
const STR = {
  en: { copy: 'Copy', more: (n) => `Show all ${n} lines` },
  es: { copy: 'Copiar', more: (n) => `Mostrar las ${n} líneas` },
};
// Where the live guide is. CI builds the Pages copy with PAGES_SITE and PAGES_BASE set (.github/workflows/pages.yml);
// a local build falls back to the public site, so a copied prompt always carries a link that works.
const SITE = (process.env.PAGES_SITE ?? 'https://emb715.github.io').replace(/\/$/, '');
const BASE = (process.env.PAGES_BASE ?? '/lean-agile-agentic').replace(/\/$/, '');
const pageUrl = (file, pid) => `${SITE}${BASE}${isEs(file) ? '/es' : ''}/guide/#${pid}`;
const isEs = (file) => /\/content\/es\//.test(file?.path ?? '');
const strOf = (file) => (/\/content\/es\//.test(file?.path ?? '') ? STR.es : STR.en);

const walk = (node, fn, parent = null) => {
  fn(node, parent);
  if (node.children) [...node.children].forEach((c) => walk(c, fn, node));
};
const textOf = (n) => (n.type === 'text' ? n.value : (n.children || []).map(textOf).join(''));
const el = (tagName, properties = {}, children = []) => ({ type: 'element', tagName, properties, children });
const txt = (value) => ({ type: 'text', value });

function parseMeta(meta = '') {
  const out = {};
  for (const m of meta.matchAll(/(\w+)="((?:[^"\\]|\\.)*)"/g)) out[m[1]] = JSON.parse(`"${m[2]}"`);
  return out;
}
// content/details/02-gates.mdx -> "gates"; details/rollout.mdx -> "rollout"
const detailIdOf = (file) => {
  const m = /content\/(?:es\/)?details\/(?:\d+-)?([\w-]+)\.mdx$/.exec(file?.path ?? '');
  return m ? m[1] : null;
};

export function rehypeCodeFolds() {
  return (tree, file) => {
    const T = strOf(file);
    walk(tree, (node, parent) => {
      if (node.type !== 'element' || node.tagName !== 'pre' || !parent) return;
      const code = node.children.find((c) => c.type === 'element' && c.tagName === 'code');
      const meta = parseMeta(code?.properties?.metastring ?? code?.data?.meta); // MDX: metastring; plain md: data.meta
      if (!code || !meta.title) return;
      let body = textOf(code).replace(/\n$/, '');
      if (meta.title.startsWith('prompt:') && body.includes('PAGE_URL')) {
        body = body.replaceAll('PAGE_URL', pageUrl(file, detailIdOf(file)));
        // The prompt text is shared by both languages (verify-i18n keeps code identical); the reader's language is the report's.
        if (isEs(file)) body = body.replace(/^Source:/m, 'Write your report in Spanish.\nSource:');
        meta.lines = `${body.split('\n').length} lines`;
      }
      const n = body.split('\n').length;
      const props = { className: ['code'], 'data-lines': String(n) };
      if (n > LONG) props['data-long'] = '1';
      const children = [
        el('figcaption', {}, [
          el('span', { className: ['fn'] }, [txt(meta.title)]),
          ...(meta.lines ? [el('span', { className: ['ln'] }, [txt(meta.lines)])] : []),
          el('button', { type: 'button', className: ['copy'], 'data-copy': '1' }, [txt(T.copy)]),
        ]),
        el('div', { className: ['cb'] }, [el('pre', { tabIndex: 0 }, [el('code', {}, [txt(body)])])]),
      ];
      if (n > LONG) children.push(el('button', { type: 'button', className: ['more'], 'data-more': '1' }, [txt(T.more(n))]));
      parent.children[parent.children.indexOf(node)] = el('figure', props, children);
    });
  };
}

export function rehypeDetailOutline() {
  return (tree, file) => {
    const pid = detailIdOf(file);
    if (!pid) return;
    const slugger = new GithubSlugger(); const outline = []; let t = 0;
    walk(tree, (node) => {
      if (node.type !== 'element') return;
      if (node.tagName === 'h3' || node.tagName === 'h2') {
        const label = textOf(node).trim(); const id = `${pid}-${slugger.slug(label)}`;
        node.properties = { ...node.properties, id };
        outline.push({ kind: 'section', id, label });
      } else if (node.tagName === 'figure' && node.properties?.className?.includes('code')) {
        const title = textOf(node.children[0].children[0]).trim(); const id = `${pid}-code-${++t}`;
        node.properties.id = id;
        outline.push({ kind: 'template', id, label: title.replace(/(:|\s—|\s\().*$/, '') || title });
      }
    });
    file.data.astro ??= {}; file.data.astro.frontmatter ??= {}; file.data.astro.frontmatter.outline = outline;
  };
}

export function rehypeExternalLinks() {
  return (tree) => {
    walk(tree, (node) => {
      if (node.type === 'element' && node.tagName === 'a' && /^https?:/.test(node.properties?.href || '')) {
        node.properties.target = '_blank';
        node.properties.rel = 'noopener noreferrer';
      }
    });
  };
}
