# Design — brand palette and assets

maintainer-kit has one small brand system, shared by the README, the
hero banner, and the static HTML dashboard. Keep it consistent: if you
add a new visual surface (screenshot, diagram, slide), use these colors
and these assets — do not invent a new palette.

## Palette

| Name | Hex | Role |
| --- | --- | --- |
| Primary teal | `#14b8a6` | Main brand color: logo head, links, highlights, dashboard accents |
| Accent amber | `#f59e0b` | Secondary accent: logo ears/eyes/nose, warnings, callouts |
| Navy | `#0f172a` | Dark background (banner, dashboard) and dark text on light surfaces |
| Slate | `#64748b` | Muted text and secondary labels |
| Light background | `#f8fafc` | Light page background |
| Light teal | `#5eead4` | Bright highlight for small details (whiskers, glows, hover states) |

The palette comes from the hero banner (`docs/assets/banner.png`): a
dark navy background with a teal robot squirrel, amber ears and wrench,
and light-teal glow details.

## Logo

`docs/assets/logo.svg` — a hand-drawn inline SVG, `viewBox 0 0 128 128`,
transparent background. A geometric squirrel head in primary teal, with
amber inner ears and eyes, a hex-nut nose in amber (the maintainer's
tool, in the squirrel's face), and light-teal whiskers. Navy is used
only for the pupils, so the mark stays readable on both dark and light
backgrounds.

Usage:

- README hero: centered, `width="120"`.
- It reads cleanly at 48 px and 128 px; below 48 px prefer the banner
  or a text wordmark instead.
- Do not recolor, stretch, or add a background box. The mark is the
  whole logo — there is no separate wordmark file.

## Icons

`docs/assets/icons/` — six line-style SVG icons, one per feature group:

| File | Feature group |
| --- | --- |
| `review.svg` | Review — magnifier with a check mark |
| `triage.svg` | Triage — inbox with a tag |
| `release.svg` | Releases — version tag |
| `health.svg` | Health — heart with a pulse line |
| `achievements.svg` | Achievements — trophy |
| `dashboard.svg` | Dashboard — grid layout |

All icons share the same construction so they read as a set:

- `viewBox="0 0 24 24"`, `fill="none"`, `stroke="currentColor"`,
  `stroke-width="2"`, round caps and joins.
- `currentColor` stroke, so they inherit the surrounding text color —
  never hard-code a color inside an icon.
- Each file has a `<title>` describing the icon.

In the README features table they are embedded with explicit
`<img width="24" height="24">` tags so they render inline on GitHub.
Do not use emoji as icons in the hero or features sections — the SVG
icons are the visual language there.

## Rule: dashboard and README share the palette

The static HTML dashboard (`dashboard` command, `src/dashboard.ts`)
and the README use the same six hex values above. The dashboard was
re-themed to this palette: light theme on `#f8fafc` with navy headings
`#0f172a`, teal `#14b8a6` accents and amber `#f59e0b` highlights, and a
dark theme via `prefers-color-scheme` on `#0f172a` with `#1e293b` cards
and `#e2e8f0` text. See "Dashboard" below for the full variable list.

## Dashboard

The dashboard (`src/dashboard.ts`, `renderDashboard()`) is a single
self-contained HTML file: inline CSS and inline JS only, zero external
requests — no stylesheets, scripts, fonts, or images loaded from the
network. The design tokens live in one `:root` block; the dark theme
overrides the same variables inside
`@media (prefers-color-scheme: dark)`.

### CSS variables

| Variable | Light | Dark | Role |
| --- | --- | --- | --- |
| `--bg` | `#f8fafc` | `#0f172a` | Page background |
| `--card` | `#ffffff` | `#1e293b` | Section cards |
| `--surface-muted` | `#f1f5f9` | `#0f172a` | Table headers, callout background |
| `--ink` | `#0f172a` | `#e2e8f0` | Headings, scores, labels |
| `--body` | `#334155` | `#cbd5e1` | Body text |
| `--muted` | `#64748b` | `#94a3b8` | Meta text, empty states |
| `--border` | `#e2e8f0` | `#334155` | Card/table borders, gauge track |
| `--accent` | `#14b8a6` | `#14b8a6` | Section icons, gauge (good), chart bars |
| `--accent-light` | `#5eead4` | `#5eead4` | Bright highlight details |
| `--accent-soft` | `#ccfbf1` | `#134e4a` | Light teal tint |
| `--amber` | `#f59e0b` | `#f59e0b` | Warnings, gauge (warn), top-contributor bar |
| `--amber-soft` | `#fef3c7` | `#451a03` | Amber tint |
| `--good` | `#16a34a` | `#4ade80` | Good scores, bars, callouts |
| `--bad` | `#dc2626` | `#f87171` | Bad scores, gauge (bad), callouts |
| `--warn` | `#b45309` | `#fbbf24` | Warning text |
| `--radius` | `12px` | `12px` | Card and canvas corner radius |
| `--font` | system stack | system stack | `system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif` |

Good/bad/warn text colors are lightened in the dark theme so they
stay readable on the dark tints; the brand teal and amber stay the
same in both themes.

### Layout

- Typography scale: `h1` 28 px, `h2` 20 px, `h3` 16 px, body 15 px,
  meta/empty text 13–14 px; line-height 1.55 (headings 1.2–1.35).
- Spacing scale `--space-1` … `--space-6` (4/8/12/16/24/32 px).
- Every section is a card: `var(--card)` background, 1 px
  `var(--border)` border, `var(--radius)` corners, soft shadow.
- Page background: a subtle dot grid drawn with an inline CSS
  `radial-gradient` (24 px spacing, teal dots at 13% opacity) — no
  image file, no external request.
- Tables: muted header row, `white-space: nowrap` on headers and on
  the first (number) column so issue numbers and dates never wrap
  mid-token; long titles wrap at word boundaries only.
- A `max-width: 640px` breakpoint tightens padding and shrinks the
  gauge on narrow screens.

### Header and logo mark

The header is the inline SVG logo mark (48 px) next to the repo name,
description, and meta line (default branch, open issues, generation
time). The mark is a simplified inline variant of `logo.svg` for the
dashboard only: amber ears on a teal head with navy eyes, an amber
wrench across the lower-right corner, on a dark-navy rounded square
with a thin slate outline so the badge stays visible on dark
backgrounds. It is drawn inline in the HTML, not loaded from a file.

### Section icons

Every section heading carries an inline SVG icon (24×24, stroke 2,
round caps and joins, `stroke="currentColor"`, teal via CSS), built to
the same construction rules as `docs/assets/icons/`:

| Section | Icon |
| --- | --- |
| Health score | Gauge with a needle |
| Top contributors | Two people |
| Stale items | Clock |
| Recent merged PRs | Git merge |
| Dependency audit | Shield with a check |
| Bus-factor callout | Warning triangle |

No emoji anywhere in the dashboard output — the warning callout that
used to be `⚠️` is now the warning-triangle icon.

### Gauge and chart

- Health gauge: SVG arc, track in `var(--border)`; the arc is teal
  (`--accent`) at 80+, amber (`--amber`) at 50–79, red (`--bad`)
  below 50.
- Contributors chart: canvas bars in teal, amber for the top
  contributor; the chart JS reads the colours from the CSS variables
  (`getComputedStyle`) so the bars follow the active light/dark theme.
- Area bars: green (`--good`) at 80%+, amber at 50–79%, red below.

### Footer and screenshots

The footer reads `Generated by maintainer-kit v<version> · <timestamp>`;
the version is read from `package.json` at render time, never
hardcoded. Reference screenshots of a live dashboard
(`facebook/react`, rendered as `react/react` after the repo moved
orgs) are `docs/assets/dashboard-screenshot.png` (light) and
`docs/assets/dashboard-screenshot-dark.png` (dark).
