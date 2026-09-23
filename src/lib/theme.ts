// Inline <head> script, run before first paint so the page never flashes the wrong theme.
// The reader's saved choice wins; otherwise the OS preference. Both views share one key.
export const themeInit = (flourish?: 'on' | 'off') =>
  `var t=null;try{t=localStorage.getItem('lean-agentic-theme')}catch(e){}if(t!=='dark'&&t!=='light')t=matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light';document.documentElement.setAttribute('data-theme',t);` +
  (flourish ? `document.documentElement.setAttribute('data-flourish','${flourish}');` : '');
