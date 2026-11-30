// The play's lookups: with no script every step shows, both lanes side by side. With it, a step bar narrows
// the list to one step at a time (the comparison is one row read across), and "show all" puts it back.
export function initPlay(): void {
  const root = document.querySelector<HTMLElement>('[data-lookups]');
  if (!root) return;
  const bar = root.querySelector<HTMLElement>('[data-step-bar]');
  const rows = [...root.querySelectorAll<HTMLElement>('[data-row]')];
  const steps = [...root.querySelectorAll<HTMLButtonElement>('[data-step]')];
  const all = root.querySelector<HTMLButtonElement>('[data-step-all]');
  if (!bar || !rows.length || !all) return;
  const show = (i: number | 'all') => {
    rows.forEach((r, j) => { r.hidden = i !== 'all' && j !== i; });
    steps.forEach((b, j) => b.setAttribute('aria-pressed', String(i === j)));
    all.setAttribute('aria-pressed', String(i === 'all'));
    root.dataset.showing = String(i);
  };
  steps.forEach((b, j) => b.addEventListener('click', () => show(j)));
  all.addEventListener('click', () => show('all'));
  bar.hidden = false;
  show(0);
}
