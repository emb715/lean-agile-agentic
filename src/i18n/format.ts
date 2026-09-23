// Pure helpers, safe in the browser bundle (no dictionaries here).
export const fmt = (s: string, v: Record<string, string | number> = {}) => s.replace(/\{(\w+)\}/g, (_, k) => String(v[k] ?? `{${k}}`));
/** Picks the key_one / key_other form for n, then fills the placeholders (n is always available as {n}). */
export const plural = (ui: Record<string, string>, key: string, n: number, v: Record<string, string | number> = {}) =>
  fmt(ui[`${key}_${n === 1 ? 'one' : 'other'}`], { n, ...v });
