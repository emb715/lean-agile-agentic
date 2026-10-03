/** The story's cast is swapped client-side, so every place a scene names the team or the agent is a marked span the
 *  script can rewrite. Server-rendered with the first cast member; src/scripts/story.ts picks another at random.
 *  Shared by the Story's prose and the comic panels so the two can never disagree about the markup. */
export interface CastMember { team: string; agent: string }

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

/** Escapes, then replaces {team} / {Team} / {agent} with the spans the cast switcher looks for. Returns HTML. */
export const castFill = (first: CastMember) => (s: string) =>
  esc(s).replace(/\{(team|Team|agent)\}/g, (_, k) =>
    k === 'agent' ? `<span data-agent>${esc(first.agent)}</span>`
      : k === 'Team' ? `<span data-team data-cap>${esc(cap(first.team))}</span>`
        : `<span data-team>${esc(first.team)}</span>`);
