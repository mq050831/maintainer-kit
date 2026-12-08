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
and the README must use the same six hex values above. That is the
target state, not yet the current one: the dashboard as committed today
still renders with its original light gray/blue palette (light
background `#f9fafb`, dark text `#111827`, blue `#2563eb`, green
`#16a34a`, red `#dc2626`). Aligning the dashboard to this palette is
owned by the dashboard workstream — do not change `src/dashboard.ts`
from this workstream. When the dashboard is re-themed, update this
file to record that the two surfaces match.
