# maintainer-kit v0.2.0: release notes (draft)

> Paste into the GitHub release for tag `v0.2.0`. Tag the release with
> `git tag v0.2.0 && git push origin v0.2.0` first. No tags have been
> published yet. Full changelog: [CHANGELOG.md](../CHANGELOG.md).

## What's new

v0.2.0 turns a four-command tool into a full maintainer workbench:
**20 commands** (up from 4), an offline demo mode, a static HTML
dashboard, contributor recognition, and a visual identity. Still zero
runtime dependencies, still read-only by default.

### Dashboard

`dashboard` generates a self-contained static HTML page: health gauge,
contributor chart, stale items, recent merged PRs, activity timeline,
top reviewers, label distribution, achievements preview, quick actions,
and an optional local dependency audit (`--audit`). Inline CSS/JS only,
no external requests, no SVG: it opens from disk or any static host,
in light and dark themes.

```sh
maintainer-kit dashboard owner/repo --out dashboard.html
```

### Try it with no token, no network

`demo` runs every read-only command against built-in fixture data:

```sh
maintainer-kit demo health
maintainer-kit demo pr-review
maintainer-kit demo dashboard --out demo.html
```

### Know what needs a human first

| Command | What it does |
| --- | --- |
| `review-queue` | Open PRs ranked by review urgency (age, wait time, diff size, review state, check status). |
| `milestone` | Progress of open milestones with due status (`overdue` / `due-soon` / `on-track` / `no-due-date`). |
| `labels [sync]` | Sync the `labels` section of `.maintainerkit.json` to the repo. Dry run by default. |

### Recognize contributors

| Command | What it does |
| --- | --- |
| `achievements` | Earned badges: First PR, Ten PRs, Reviewer, Bug Hunter, Docs Hero, Streak Keeper, Night Owl, Weekend Warrior, Comeback Kid. |
| `leaderboard` | Ranked board with tiers (Core / Regular / Rising / Newcomer); `--season <days>` for a time-boxed board. |
| `motivate` | A random encouragement line; `--version` now prints a rotating daily maintainer tip alongside the version. |

### The daily workflow, finished

| Command | What it does |
| --- | --- |
| `doctor` | Setup check (token, config, Node/npm, cache) with a fix hint per item. |
| `config init` | Scaffold a commented `.maintainerkit.json`. |
| `weekly` | Health + stale + contributors in one digest. |
| `release` | Create a GitHub release from generated notes (dry run by default). |
| `stale`, `contributors`, `health`, `first-issue` | The queue, the people, the scorecard, and the on-ramp for newcomers. |
| `release-notes --changelog` / `--write` | Keep-a-Changelog output and safe prepends to `CHANGELOG.md`. |
| `pr-review --comment`, `triage --close-duplicates` | The two opt-in writes, both gated behind explicit flags. |

### Under the hood

- 30 s per-request timeout (override with
  `MAINTAINER_KIT_TIMEOUT_MS`), parallel fetches (max 5), opt-in
  response cache (`MAINTAINER_KIT_CACHE_DIR`).
- Large-repo pagination capped at 10 pages / 1,000 items (GitHub
  returns 422 past page 10); `health` falls back gracefully when the
  search API refuses a repo.
- First-timer detection via commit history; annotated tags resolved
  for `--since`; risk paths match whole path segments; `audit` warns
  instead of reporting zero when the registry is unreachable.
- **453 tests passing offline** (`npm test`, `node:test`).

## Upgrade notes

- No breaking changes to existing commands or flags. v0.1.0 workflows
  keep working as-is.
- The new commands are additive; the only new file a repo gains is
  the optional `.maintainerkit.json` from `config init`.
- The README, command reference, examples, troubleshooting guide, and
  changelog are all in the repo. Start with
  `maintainer-kit demo health`.
