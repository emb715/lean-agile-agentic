# Design

## Visual theme
Workshop wall: warm paper ground, ink type, marker-highlight chips, taped printout cards with hard offset shadows, Caveat handwriting as the annotation layer. Modern product-page composition layered on top: roomy container (max 1200px), pill navigation, floating cards, generous vertical rhythm.

## Color palette
Tokens (light / dark):
- --bg `#F6F0E4` / `#191512` — page ground
- --card `#FFFDF7` / `#241E18` — raised cards, mats
- --tape `#E9DFC9` / `#4A3E30` — tape strips, microlabel fills
- --ink `#2A2118` / `#F5EFE2` — body + display text
- --ink2 `#5C5140` / `#C9BCA4` — secondary
- --ink3 `#6E6350` / `#9C8F7A` — labels (mono, used ≥11px)
- --accent `#A63E0C` / `#F0A45C` — accent text, primary button (button text: `#FFFDF7` light / `#201808` dark)
- --teal `#0E6C63` / `#69C7B4` — secondary accent (pills, one arrow)
- --swipe-bg `#F7D354` / `#F2C94C` — highlighter chips; --swipe-ink `#2A2118` / `#201808` always the ink on them

Contrast (computed): body on bg 16.9:1 / 15.7:1; ink2 7.5:1; ink3 5.6:1; accent-as-text 5.9:1 / 6.9:1; button text on accent 5.9:1 / 8.4:1; ink on swipe ≈ 12:1 / 9:1. All AA.

## Typography
- Display/headings: Geist Sans 700 (site-wide); Caveat 700 for the handwritten result line at clamp(58px→132px)
- Body: Geist Sans 400, 16.5px/1.65, max 65ch
- Labels/eyebrows/captions: Geist Mono 500–600, 11–12px, uppercase, tracking +0.08–0.14em
- Packages: @fontsource/geist-sans, @fontsource/geist-mono, @fontsource/caveat

## Components
- Pill nav (seg buttons, hard shadow, active chip rotates ±1deg)
- Tape labels (clip-path polygon tape strips)
- Torn cards: radius 12/4/10/6, 1px ink-alpha border, hard shadow 3px 4px 0 ink-alpha
- Highlighter chip: full background, ink text, slight rotate, border-radius 4px
- Marker sticker pills (gain pillar links)
- Taped screenshot prints (cards with two tape strips at top corners, tilt ±1deg)

## Layout
- Container 1200px max, 18–32px gutters, full-bleed sections escape to page edges via negative margins
- Section vertical padding clamp(64px, 10vw, 120px); jitter dashed rules as dividers
- 2×2 grids (seats, deeper) collapsing to 1 column at 519px

## Elevation
Hard offset shadows only (no blur), ink-alpha at 12–20%; no glass, no glow.

## Motion
Transform/opacity only, ease-out exponential, gated by prefers-reduced-motion. Slider smooth-scroll gated.