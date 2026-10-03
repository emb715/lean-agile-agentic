# Product

## Register
brand

## Users
Engineering teams adopting AI coding agents: engineers running them, reviewers and tech leads reading what agents produce, product & stakeholders tracking the work, and new joiners ramping up. The site itself is read by the owner's peers evaluating the method.

## Product purpose
Lean Agentic Agile is Lean Agile for a team where agents write much of the code: the values stay the same (small batches, visible work, quality built in, fast feedback); what changes is where things are written down and what enforces them. The guide presents the method as 26 sourced pillars, one page per reading style (brief overview, whole method on one page, dense reference, guided tour, story of one change).

## Brand personality
Warm, precise, workshop-honest. Hand-annotated like a method written by practitioners: kraft-paper warmth, marker swipes, Caveat margin notes bossing you down the page. Never corporate, never neon-tech-cool, never templated SaaS.

## Anti-references
- Templated AI landing pages: cyan-on-dark glow, purple-blue gradient mesh, gradient text, hero-metric template (big number, small label, stats row, gradient accent)
- Overused fonts (Inter, Roboto, Arial) and monospace-as-tech-vibes shorthand
- Glassmorphism, side-stripe borders, identical card grids, modals
- Cold enterprise navy-and-gold

## Strategic design principles
- The equation is the guide's best artifact: result big (the payoff), addends small — still reads as an equation.
- The guide shows itself working, never a schematic of itself: the Overview's five slides are the views themselves, rendered live in frames, which is the strongest version of that rule — a picture of a page can go stale, the page cannot.
- Claims trace to sources; invented framing is labelled as the guide's own.
- The page must stay complete without JavaScript.
- WCAG AA serious/critical pass in both themes; no sideways scroll at 375px.

## Overview header (settled)
The overview header presents the product like the strong SaaS reference designs: outcome-focused headline, clear CTA, real product preview. Six presentations were drawn as variant mocks and the owner picked **d, "The Practitioner's Desk"** — the workshop look evolved into a modern product-page composition, not a SaaS rebuild. All six are gone now, d included: the real page is signed off, and a mock kept past its sign-off is a second answer to a settled question.

The header's row of ways in is tiered and descends: one blue sticker (the single primary action on the page), one drawn button beside it, one underlined link. Which line an entry sits on, and how it is drawn, is declared in `content/data/overview.yaml` (`as:`), not counted in the template. The product preview below it is the carousel, and its five slides are the five views running in frames rather than screenshots of them — see the principle above.