# Design — brand palette and assets

maintainer-kit has one small brand system, shared by the README, the
hero banner, and the static HTML dashboard. Keep it consistent: if you
add a new visual surface (screenshot, diagram, slide), use these colors
and these assets — do not invent a new palette.

## Palette

| Name | Hex | Role |
| --- | --- | --- |
| Primary teal | `#14b8a6` | Main brand color: logo line work, links, highlights, dashboard accents |
| Accent amber | `#f59e0b` | Secondary accent: logo acorn, dusk glow in the banners, warnings, callouts |
| Deep navy | `#0f172a` | Dark background (banner, dashboard) and dark text on light surfaces |
| Slate | `#64748b` | Muted text and secondary labels |
| Light background | `#f8fafc` | Light page background |
| Light teal | `#5eead4` | Bright highlight for small details (logo line work, glows, hover states) |

The palette comes from the hero banner (`docs/assets/banner.png`): a
watercolor squirrel in warm amber-brown on a deep navy wash, with
muted teal foliage and a soft amber dusk glow.

## Natural watercolor direction

The brand visuals are natural, elegant, and restrained: a real
squirrel — never blocky, geometric, or cartoonish — rendered as a
single flowing line drawing for the logo and as soft watercolor for
the banners, in muted teal and warm amber on deep navy, with generous
clean negative space and no text inside the artwork itself. The
palette does not change — the natural treatment is the new element.
Keep the same direction on any future visual: organic shapes, calm
harmonious colors, the squirrel as the only figurative element, no
text inside the artwork itself.

The dashboard's own UI is a separate, code-level treatment
(translucent frosted-glass cards over a mesh gradient, described
under "Rule: dashboard and README share the palette" below) and is
not part of this direction; the README imagery and the dashboard UI
share only the palette.

## PNG asset inventory

All brand assets are PNG files under `docs/assets/`. There are no SVG
assets anywhere in the project — see the No-SVG rule below.

| Path | Purpose |
| --- | --- |
| `docs/assets/logo.png` | The logo: a sitting squirrel drawn as a single flowing line in light teal on deep navy, with a large gracefully curved tail and one small amber acorn. The mark is the whole logo — there is no separate wordmark file. README hero, centered, displayed at 120 px. It reads cleanly at 120 px and 48 px; at 32 px the silhouette still reads as a squirrel, though the eye and acorn drop out. Do not recolor, stretch, or add a background box. |
| `docs/assets/banner.png` | The hero banner: a soft watercolor scene — a natural amber-brown squirrel on a slender branch with sparse teal and amber leaves, on a deep navy watercolor wash, subject on the right with open space on the left. No text. README hero, full width, directly under the badge row. |
| `docs/assets/banner-glass.png` | The companion banner: a light watercolor forest-dusk scene — a natural red squirrel on a mossy branch in a misty teal forest, with a warm amber dusk glow on the right and open space in the middle. No text. README "Feature tour" header. The filename is historical (it previously held a Liquid Glass variant); the image is now the light watercolor companion to `banner.png`. |
| `docs/assets/features-strip.png` | The features strip: the line-art logo on the left and the six feature icons in a row — magnifier/check, inbox, rocket, heart/pulse, trophy, dashboard grid — as flat panels on deep navy with a soft teal glow. Composed from the real logo and icon files, not generated as one image. README "Feature tour", above the dashboard gallery. |
| `docs/assets/icons/review.png` | Review feature icon — magnifier with a check mark. Feature showcase, displayed at 48 px. |
| `docs/assets/icons/triage.png` | Triage feature icon — inbox with a tag. Feature showcase, displayed at 48 px. |
| `docs/assets/icons/release.png` | Releases feature icon — rocket. Feature showcase, displayed at 48 px. |
| `docs/assets/icons/health.png` | Health feature icon — heart with a pulse line. Feature showcase, displayed at 48 px. |
| `docs/assets/icons/achievements.png` | Achievements feature icon — trophy. Feature showcase, displayed at 48 px. |
| `docs/assets/icons/dashboard.png` | Dashboard feature icon — grid layout. Feature showcase, displayed at 48 px. |
| `docs/assets/icons/contributors.png` | Contributors icon — three people with an amber star. Dashboard "Top contributors" section. |
| `docs/assets/icons/activity.png` | Activity icon — rising pulse line with amber dots. Dashboard activity timeline. |
| `docs/assets/icons/labels.png` | Labels icon — tag with an amber ring. Dashboard label distribution. |
| `docs/assets/icons/reviewers.png` | Reviewers icon — three people avatars. Dashboard "Top reviewers" section. |
| `docs/assets/icons/stale.png` | Stale icon — clock and hourglass. Dashboard stale items. |
| `docs/assets/icons/prs.png` | Pull-requests icon — branch lines merging at an amber node. Dashboard merged PRs. |
| `docs/assets/icons/trends.png` | Trends icon — rising bars with an upward arrow (teal outlines, solid amber bar). Dashboard Trends section. |
| `docs/assets/icons-embed/` | Small (48 px logo 96 px) downscaled copies of the logo and icons, used only for base64 embedding in the generated dashboard HTML so the file stays small. Regenerate from the 256 px originals if an icon changes. |
| `docs/assets/dashboard-screenshot-light.png` | Reference screenshot of a live dashboard (light theme): health gauge, contributor chart, stale items, and recent merged PRs. README "Feature tour" gallery. |
| `docs/assets/dashboard-screenshot-dark.png` | Reference screenshot of a live dashboard (dark theme): same content as the light screenshot. README "Feature tour" gallery. |
| `docs/assets/dashboard-tab-contributors.png` | Reference screenshot of the dashboard Contributors tab (light theme): ranked contributor table with sort control. README "Feature tour". |
| `docs/assets/dashboard-tab-stale.png` | Reference screenshot of the dashboard Stale tab (light theme): stale issues/PRs with filters. README "Feature tour". |

The six feature icons share one visual language so they read as a set:
same line style, same teal/amber palette, same proportions. Do not use
emoji as icons in the hero or features sections — the PNG icons are the
visual language there.

## No-SVG rule

**No SVG anywhere in maintainer-kit.** No `.svg` files in the repo, no
inline `<svg>` markup in the README or in the dashboard HTML, no SVG
logo, and no SVG icons.

Reason: the user explicitly rejects SVG for this project and wants the
visual identity in PNG only. This is a preference, not a technical
limitation — it applies even where SVG would be the conventional
choice (logo, icons, the dashboard gauge).

What this means in practice:

- The README references PNG files only. The old shields.io badge
  images were SVG, so the badge row is plain text links instead.
- The dashboard (`src/dashboard.ts`) renders its gauge, chart, and
  section icons without SVG: the contributor and label charts are
  canvas, the gauge is a CSS conic-gradient, and section icons are
  PNG files embedded as base64 data URIs. The dashboard rework that
  removed the remaining inline SVG is complete; this document states
  the rule it satisfies.
- New assets are added as PNG. If a tool only exports SVG, convert it
  to PNG before committing.
- Do not reintroduce SVG to "fix" a rendering quirk — fix the PNG or
  the CSS instead.

### Enforcement

- `src/no-svg.test.ts` fails the suite if `README.md` contains `.svg`
  or `<svg`, if any local image path referenced by the README does not
  exist in the repo, or if any `.svg` file exists anywhere under
  `docs/assets/`.
- The same test asserts the README references every expected PNG brand
  asset (logo, banner, the six feature icons, both dashboard
  screenshots) and that each of those files exists.
- Run `npm test` before pushing; a red no-SVG test means an SVG
  reference slipped back in.

## Rule: dashboard and README share the palette

The static HTML dashboard (`dashboard` command, `src/dashboard.ts`)
and the README use the same six hex values above. The dashboard is
styled in the Liquid Glass language: translucent frosted-glass cards
(`backdrop-filter: blur(20px) saturate(170%)`) floating over a rich
colourful mesh-gradient backdrop, with specular inset highlights,
gradient borders, and a teal → amber → violet → sky accent bar under
the hero. The theme toggle switches `html[data-theme]` between light
and dark (default follows `prefers-color-scheme`, choice saved in
`localStorage`); the dark theme is dark glass (`#0b1120` base) over
the same mesh deepened to navy. Text stays legible by keeping the
glass surfaces opaque enough and darkening body text in the light
theme. See "Dashboard" below for the full variable list.

## Dashboard

The dashboard (`src/dashboard.ts`, `renderDashboard()`) is a single
self-contained HTML file: inline CSS and inline JS only, zero external
requests — no stylesheets, scripts, fonts, or images loaded from the
network. The design tokens live in one `:root` block; the dark theme
overrides the same variables inside
`html[data-theme="dark"]`, set by the theme toggle (default follows
`prefers-color-scheme`, choice saved in `localStorage`).

### CSS variables

| Variable | Light | Dark | Role |
| --- | --- | --- | --- |
| `--bg` | `#f8fafc` | `#0b1120` | Page background base under the mesh |
| `--mesh` | teal/amber/violet/sky/pink radial gradients over `#e0f2fe → #f0fdfa → #fdf2f8` | same mesh deepened over `#0b1120 → #111c33 → #1a1033` | Colourful backdrop the glass floats over |
| `--card` | translucent glass gradient (`--glass-hi` → `--glass-bg`) | translucent dark glass gradient | Section cards |
| `--glass-blur` | `blur(20px) saturate(170%)` | `blur(20px) saturate(170%)` | Frosted-glass filter on cards, tabs, buttons |
| `--glass-border` | light gradient border | light gradient border | Card/button borders that catch the light |
| `--glass-specular` | `rgba(255,255,255,0.28)` inset top highlight | `rgba(255,255,255,0.28)` inset top highlight | Specular edge highlight |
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
| `--radius` | `20px` | `20px` | Card corner radius (hero `24px`, small elements `14px`) |
| `--font` | system stack | system stack | `system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif` |

Good/bad/warn text colors are lightened in the dark theme so they
stay readable on the dark tints; the brand teal and amber stay the
same in both themes.

### Layout

- Typography scale: `h1` 30 px, `h2` 21 px, `h3` 16 px, body 15 px,
  meta/empty text 13–14 px; line-height 1.55 (headings 1.2–1.35).
- Spacing scale `--space-1` … `--space-6` (4/8/12/16/24/32 px).
- Every section is a glass card: translucent gradient background,
  1 px gradient border, `20px` corners, specular inset top highlight
  and soft shadow; cards lift and glow slightly on hover.
- Page background: the `--mesh` gradient (teal, amber, violet, sky,
  pink radial glows) — no image file, no external request. The glass
  is translucent enough for the mesh to show through at the edges.
- Motion: tab panels fade/slide in (`panel-in`, 0.35s), buttons lift
  on hover and press to `scale(0.97)`, all surfaces cross-fade on
  theme toggle (0.35s); `prefers-reduced-motion` disables animation.
- Empty states: a dashed glass panel with the section icon and a
  friendly message (e.g. "No items stale for 90+ days — nice work!").
- Print CSS flattens the glass to solid white so the page prints
  cleanly.
- Tables: muted header row, `white-space: nowrap` on headers and on
  the first (number) column so issue numbers and dates never wrap
  mid-token; long titles wrap at word boundaries only.
- A `max-width: 640px` breakpoint tightens padding and shrinks the
  gauge on narrow screens.

### Header and logo mark

The header shows the repo name, description, and meta line (default
branch, open issues, generation time) next to the logo mark. The mark
is `docs/assets/logo.png` itself, embedded as a base64 data URI (small
copy in `docs/assets/icons-embed/logo.png`), on a gradient navy-to-teal
header. The header also holds the theme-toggle button.

### Section icons

Every section heading carries a PNG icon embedded as a base64 data
URI (small copies in `docs/assets/icons-embed/`, generated from the
256 px originals in `docs/assets/icons/`). No SVG, no external files:

| Section | Icon file |
| --- | --- |
| Health score | `icons/health.png` |
| Top contributors | `icons/contributors.png` |
| Stale items | `icons/stale.png` |
| Recent merged PRs | `icons/prs.png` |
| Dependency audit | `icons/health.png` |
| Activity timeline | `icons/activity.png` |
| Top reviewers | `icons/reviewers.png` |
| Label distribution | `icons/labels.png` |
| Achievements preview | `icons/achievements.png` |
| Quick actions | `icons/dashboard.png` |

If an icon file is missing at generation time, the dashboard falls
back to a plain CSS letter tile — never to SVG. No emoji anywhere in
the dashboard output.

### Gauge and chart

- Health gauge: a CSS `conic-gradient` disc, teal (`--accent`) at
  80+, amber (`--amber`) at 50–79, red (`--bad`) below 50.
- Contributors chart: canvas bars in teal, amber for the top
  contributor; the chart JS reads the colours from the CSS variables
  (`getComputedStyle`) so the bars follow the active light/dark theme.
- Area bars: green (`--good`) at 80%+, amber at 50–79%, red below.

### Footer and screenshots

The footer reads `Generated by maintainer-kit v<version> · <timestamp>`;
the version is read from `package.json` at render time, never
hardcoded. Reference screenshots of a live dashboard are
`docs/assets/dashboard-screenshot-light.png` (light) and
`docs/assets/dashboard-screenshot-dark.png` (dark).
