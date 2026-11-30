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

// Presenter mode: the same page, one section per screen, with the speaker notes that stay hidden while reading.
// The page is the deck, so a slide cannot drift from the content. No script, no button: the page reads as a page.
export function initPresent(): void {
  const button = document.querySelector<HTMLButtonElement>('[data-present]');
  const bar = document.querySelector<HTMLElement>('[data-deckbar]');
  const slides = [...document.querySelectorAll<HTMLElement>('[data-slide]')];
  if (!button || !bar || !slides.length) return;
  const html = document.documentElement;
  const q = <T extends HTMLElement>(s: string) => bar.querySelector<T>(s)!;
  const prev = q<HTMLButtonElement>('[data-deck-prev]'), next = q<HTMLButtonElement>('[data-deck-next]');
  const notes = q<HTMLButtonElement>('[data-deck-notes]'), count = q<HTMLElement>('[data-deck-count]');
  const dots = [...bar.querySelectorAll<HTMLElement>('.dots i')];
  let cur = 0;
  const go = (i: number) => {
    cur = Math.max(0, Math.min(slides.length - 1, i));
    slides.forEach((s, j) => s.classList.toggle('cur', j === cur));
    dots.forEach((d, j) => d.classList.toggle('on', j === cur));
    prev.disabled = cur === 0; next.disabled = cur === slides.length - 1;
    count.textContent = (count.dataset.tpl ?? '{n} / {total}').replace('{n}', String(cur + 1)).replace('{total}', String(slides.length));
    window.scrollTo(0, 0);
  };
  const enter = () => { html.classList.add('presenting'); bar.hidden = false; go(0); next.focus(); };
  const exit = () => {
    const at = slides[cur];
    html.classList.remove('presenting', 'with-notes'); bar.hidden = true; notes.setAttribute('aria-pressed', 'false');
    slides.forEach((s) => s.classList.remove('cur'));
    at.scrollIntoView(); button.focus({ preventScroll: true });
  };
  button.hidden = false;
  button.addEventListener('click', enter);
  prev.addEventListener('click', () => go(cur - 1));
  next.addEventListener('click', () => go(cur + 1));
  q<HTMLButtonElement>('[data-deck-exit]').addEventListener('click', exit);
  notes.addEventListener('click', () => {
    const on = html.classList.toggle('with-notes');   // off by default: the audience sees the slide, not the script
    notes.setAttribute('aria-pressed', String(on));
  });
  document.addEventListener('keydown', (e) => {
    if (!html.classList.contains('presenting')) return;
    if (e.key === 'ArrowRight' || e.key === 'PageDown') { e.preventDefault(); go(cur + 1); }
    else if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); go(cur - 1); }
    else if (e.key === 'Escape') exit();
  });
}
