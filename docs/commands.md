# Command reference

All report commands print Markdown by default. Pass `--json` for
machine-readable JSON instead. The two servers are the exceptions:
`mcp` speaks JSON-RPC over stdio and `studio` serves a local web
page. Public repos need no token; set
`GITHUB_TOKEN` (or `--token <token>`) for private repos and a higher
rate limit.

Global flags:

| Flag | Meaning |
| --- | --- |
| `--token <token>` | GitHub token (or `GITHUB_TOKEN` / `GH_TOKEN` env). Read-only unless `--apply`. Prefer the env var: a flag value can show up in shell history and process listings. |
| `--json` | Print machine-readable JSON instead of Markdown. |
| `--help`, `-h` | Show usage. `--help` / `-h` work anywhere, including after a command. |

Environment:

| Variable | Meaning |
| --- | --- |
| `GITHUB_TOKEN` / `GH_TOKEN` | GitHub token, same as `--token`. |
| `MAINTAINER_KIT_CACHE_DIR` | Opt-in cache directory for GitHub GET responses (off by default; entries expire after 1 hour, or `MAINTAINER_KIT_CACHE_TTL_MS` milliseconds). Cache entries are keyed per token, so a cached response from one auth context is never served to another. |

## All commands

| Command | What it does | Key flags |
| --- | --- | --- |
| `pr-review <owner/repo> <n>` | Summarize a PR diff: files changed, risk areas, test gaps, suggested reviewers. | `--comment` |
| `triage <owner/repo>` | Label and prioritize open issues from title/body keywords; flag near-duplicates. | `--apply`, `--dry-run`, `--close-duplicates` |
| `release-notes <owner/repo>` | Group merged PRs since a tag into Features / Bug fixes / Documentation / Other. | `--since`, `--version`, `--changelog`, `--write` |
| `audit` | Run `npm audit` and `npm outdated` and summarize vulnerabilities, fixes, licenses. | `--dir` |
| `stale <owner/repo>` | List open issues and PRs gone quiet past the thresholds; optionally close them. | `--days-issue`, `--days-pr`, `--close`, `--apply` |
| `discussions <owner/repo>` | Unanswered and stale GitHub Discussions (GraphQL; always needs a token). | `--limit`, `--days`, `--json` |
| `contributors <owner/repo>` | Rank contributors from commit history with counts and activity dates. | `--since` |
| `health <owner/repo>` | Repo health scorecard, 0–100, across four areas worth 25 points each. | none |
| `first-issue <owner/repo>` | Rank open issues by approachability for first-time contributors. | `--limit` |
| `doctor` | Verify the local setup: token, config file, Node/npm, cache directory. | `--json` |
| `config init` | Scaffold a commented `.maintainerkit.json` in the current directory. | `--force`, `--json` |
| `weekly <owner/repo>` | One combined digest: health scorecard, stale report, contributor summary. | `--json` |
| `release <owner/repo>` | Create a GitHub release from generated release notes. | `--since`, `--version`, `--dry-run`, `--apply` |
| `dashboard <owner/repo>` | Generate a self-contained static HTML dashboard for a repo. | `--out`, `--audit`, `--json` |
| `review-queue <owner/repo>` | Rank open PRs by review urgency. | `--limit`, `--json` |
| `milestone <owner/repo>` | Progress report for open milestones. | `--milestone`, `--json` |
| `labels [sync] <owner/repo>` | Sync the label set from `.maintainerkit.json` to the repo. | `--apply`, `--dry-run`, `--json` |
| `achievements <owner/repo>` | Contributor achievements earned from commit and merged-PR history. | `--since`, `--json` |
| `leaderboard <owner/repo>` | Ranked contributor board with tiers. | `--since`, `--season`, `--json` |
| `demo [command]` | Offline demo of the read-only commands on fixture data. | `--json`, `--out` |
| `motivate` | Print one random encouragement line for maintainers. | `--seed`, `--json` |
| `--version` | Print the version plus today's maintainer tip. | none |
| `trends <owner/repo>` | Activity trends per week over the last N weeks, as plain-text bar charts. | `--weeks`, `--json` |
| `compare <owner/repo> <owner/repo>` | Side-by-side health comparison of two repos. | `--json` |
| `deps` | Dependency freshness for the local project. | `--dir`, `--json` |
| `insights <owner/repo>` | Maintainer insights: bus factor, concentration, single-maintainer risk, first-time vs returning. | `--since`, `--json` |
| `response-time <owner/repo>` | First-response SLA: median and p90 time to a first non-author reply, per-label breakdown, still-waiting list. | `--days`, `--sla-hours`, `--limit`, `--json` |
| `codeowners <owner/repo>` | CODEOWNERS coverage: which changed files in open PRs lack an owner, and who owns what. | `--limit`, `--json` |
| `release-ready <owner/repo>` | Release readiness checklist: CI, branch protection, CHANGELOG, open blockers, version tag. | `--version`, `--json` |
| `ai-review <owner/repo> <n>` | Hybrid PR review: rule review plus compressed redacted context packet, CODEOWNERS match, grounding verification. | `--budget`, `--json` |
| `ask "<query>" [owner/repo]` | Natural-language assistant (English/Chinese) routed to the matching command. No repo means offline demo fixtures. | `--json` |
| `semantic-triage <owner/repo>` | Bilingual TF-IDF triage: labels, priorities, duplicate clusters, reply drafts. | `--json` |
| `benchmark` | Offline ablation benchmark: compression, retrieval, redaction, grounding, routing, release gates. | `--json` |
| `ci init` | Scaffold a weekly read-only GitHub Actions workflow (`health` + `release-ready`). | `--force`, `--json` |
| `mcp` | Native MCP server over stdio exposing the 12 shared maintainer tools. | none |
| `studio` | AI Studio: local 6-tab web console on the loopback interface, offline on demo fixtures. | `--port` |

Every report command also accepts `--json` and the global `--token` flag.
Details and examples for each command follow below.

## `pr-review <owner/repo> <pr-number> [--comment]`

Summarize a pull request diff: files changed, risk areas, test gaps, and
suggested reviewers from recent committers on the touched files.

```sh
maintainer-kit pr-review microsoft/vscode 352415
maintainer-kit pr-review facebook/react 38547 --json
maintainer-kit pr-review microsoft/vscode 352415 --comment  # post the review as a PR comment (needs a token)
```

Risk is rule-based and transparent: security-sensitive paths (`auth`,
`token`, `crypto`, and others; see `riskPaths` in
[configuration](configuration.md)), migrations, lockfiles, CI workflows,
diff size, missing tests, and missing PR descriptions are each flagged
with a level (`low`/`medium`/`high`). "Migrations" means files under a
`migrations/` or `db/migrate/` directory, `.sql` files, or
`migrate*`/`migration*`-named files. A validation-schema file such as
`src/schema.ts` is not flagged. Suggested reviewers come from the
last five committers on each touched file (up to five files), excluding
the PR author. Generated files (see `generatedFilePatterns`) are excluded
from risk scoring.

`--comment` posts the rendered review as a comment on the PR via the
GitHub API. It needs a token and fails fast without one; without
`--comment` the command is read-only.

## `triage <owner/repo> [--apply] [--dry-run] [--close-duplicates]`

Label and prioritize open issues from title/body keywords, in severity
order: security: P0, crash/data loss: P0, bug: P1, performance: P1,
feature: P2, docs/question: P3. Keywords match at a word boundary, so
`bug` won't match `debug` and `rce` won't match `force`. Anything
unmatched gets `triage-needed` at P2 for a human to look at, unless a
custom label rule matches, then the custom label(s) replace
`triage-needed` (still P2).
Custom label to keyword rules from `.maintainerkit.json`
(`triageLabels`: a label is added when any of its keywords appears in
the title/body) are added on top of the built-in rules. Near-duplicate
titles are flagged so you can close dupes instead of triaging them
twice.

```sh
maintainer-kit triage mq050831/maintainer-kit            # dry run: shows what would change
maintainer-kit triage mq050831/maintainer-kit --dry-run  # same, explicit
maintainer-kit triage mq050831/maintainer-kit --apply    # writes labels back to GitHub
maintainer-kit triage mq050831/maintainer-kit --apply --close-duplicates  # also closes high-confidence duplicates
```

`--dry-run` (the default behaviour) prints the labels and priority each
issue *would* get, without touching GitHub. `--apply` writes the labels
(including `priority:P0` to `priority:P3`) via the GitHub API and needs a token with
repo scope; without a token it fails before doing any work. `--dry-run`
wins over `--apply`: `--apply --dry-run` is a safe preview that writes
nothing.

`--close-duplicates` (with `--apply`) closes an issue when it duplicates
an older open issue with a similarity score of 0.8 or higher: it posts a
comment linking the older issue ("Closing as a duplicate of #N") and then
closes it. Without `--apply` it only previews what would be closed. It
needs a token.

## `release-notes <owner/repo> [--since <tag>] [--version <vX.Y.Z>] [--changelog] [--write <file>]`

Group merged PRs since a tag into Features / Bug fixes / Documentation /
Other, ready to paste into a GitHub release.

```sh
maintainer-kit release-notes facebook/react --since v19.2.0 --version v19.2.1
maintainer-kit release-notes mq050831/maintainer-kit --since v0.1.0 --version v0.2.0 --changelog
maintainer-kit release-notes facebook/react --since v19.2.0 --version v19.2.1 --write CHANGELOG.md
```

Grouping is by PR label (`enhancement`/`feature`, `bug`/`fix`,
`documentation`/`docs`); unlabelled PRs go under Other. At most the 500
most recently updated closed PRs are considered. If `--since` names a
tag that doesn't exist, the CLI warns on stderr and covers all merged
PRs in that range instead. Check the tag name or drop `--since`. The
output also includes:

- **Breaking changes**: PRs with the `breaking-change` label, a
  conventional-commit `!` marker (`feat!: …`, `fix!: …`, including the
  scoped form `feat(api)!:`), or a
  `BREAKING CHANGE` note in the title or body. A bare mention that
  denies breaking ("No breaking changes", "this is not a breaking
  change") does not count, unless the same text also carries an
  explicit `BREAKING CHANGE:` marker. They stay in their normal
  group as well.
- **Contributors**: every unique PR author, in order of first
  appearance. Authors who have never contributed before are called out
  as first-time contributors (the CLI fetches the previous-contributor
  set from the GitHub API; without it, no one is marked first-time).
- **Compare link**: `https://github.com/<owner>/<repo>/compare/<since>...<version>`
  when `--since` is given and `--version` is a real version (not the
  `Unreleased` / `Since <tag>` placeholder).

`--changelog` renders a Keep-a-Changelog-style section instead of release
notes Markdown: `## [vX.Y.Z] - YYYY-MM-DD` with breaking changes first,
then `Added` / `Fixed` / `Changed` subsections and a contributors list.
Paste it at the top of `CHANGELOG.md` (under the `## [Unreleased]`
section, if you keep one).

`--write <file>` does that for you: it prepends the generated section to
`<file>`, creating the file with a `# Changelog` header when it doesn't
exist. It needs `--version` (the version names the section). Running it
twice with the same version is safe. The second run refuses to duplicate
the section and says so instead of writing.

## `audit [--dir <path>]`

Run `npm audit` and `npm outdated` in `--dir` (default: current
directory) and summarize. `--dir` must be an existing directory
containing a `package.json`; otherwise the command fails with a clear
error instead of reporting a false clean audit. The CLI itself makes no
network calls, but `npm audit` and `npm outdated` query the npm
registry for their data. Only the license scan is fully local. If
`npm audit` cannot reach the registry, the report warns that the counts
are incomplete instead of silently showing 0 vulnerabilities.

```sh
maintainer-kit audit
maintainer-kit audit --dir ../some-other-project --json
```

The report includes:

- Vulnerability counts by severity (critical / high / moderate / low).
- **CVE-level detail** for each vulnerability: advisory title and URL,
  affected version range, and whether a fix is available. Transitive
  vulnerabilities (where `npm audit` only names the package) are marked
  as such.
- **Fix suggestions**: e.g. `update lodash to >=4.17.21`. Major-version
  bumps are flagged so you can check for breaking changes first. When no
  fix exists, the report says so.
- Major updates from `npm outdated`, listed individually; minor updates
  are only counted in the header line.
- **License summary**: counts by license read from
  `node_modules/*/package.json` (no network), with non-permissive
  licenses (GPL/AGPL/LGPL/SSPL, and others) flagged as a warning. If
  `node_modules` is absent, the report says
  "licenses unavailable (run npm install)".

## `stale <owner/repo> [--days-issue <n>] [--days-pr <n>] [--close] [--apply]`

Find open issues and PRs that have gone quiet: no update for
`staleDaysIssue` days (issues) or `staleDaysPR` days (PRs), from
`.maintainerkit.json` (defaults: 30 / 14). Items carrying an exempt label
(defaults: `pinned`, `wontfix`, `blocked`) are skipped. Results are
sorted most-stale first.

```sh
maintainer-kit stale mq050831/maintainer-kit
maintainer-kit stale mq050831/maintainer-kit --json
maintainer-kit stale mq050831/maintainer-kit --days-issue 90 --days-pr 30
maintainer-kit stale mq050831/maintainer-kit --close            # dry run: lists what would close
maintainer-kit stale mq050831/maintainer-kit --close --apply    # actually close them (needs a token)
```

Read-only: it prints a report and never writes to the repo.

`--close` adds closing to the report. Dry run is the default: it lists
exactly which stale issues and PRs would be closed and why (days stale
and the threshold each one crossed), and closes nothing. Only
`--close --apply` actually closes them. Each one gets a short comment
("Closing as stale: no update in N days (threshold: M days)") and is
then closed via the GitHub API. `--close --apply` needs a token with
repo scope and fails before doing any work without one; `--dry-run`
wins over `--apply`, so `--close --apply --dry-run` is a safe preview.
With `--json`, the output gains a `close` object (`applied: false` with
`wouldClose`, or `applied: true` with `closed`).

## `discussions <owner/repo> [--limit <n>] [--days <n>]`

List open GitHub Discussions that still need a maintainer: answerable
discussions (Q&A categories) with no chosen answer, and the subset
untouched for `--days` days (default 30). Comments do not count as
answers. Only a chosen answer does.

Discussions have no REST endpoint, so this command uses one hand-rolled
GraphQL query over built-in fetch (no new dependency). GraphQL always
requires a token: without one the command fails fast with the token
hint, before any request. A repo with Discussions disabled reports that
instead of an empty list, and a repo that does not exist (or is not
accessible) fails with a clear error.

```sh
maintainer-kit discussions mq050831/maintainer-kit
maintainer-kit discussions mq050831/maintainer-kit --limit 20 --days 14
maintainer-kit discussions mq050831/maintainer-kit --json
```

`--limit` (default 50) caps how many discussions are scanned, newest
first; when the repo has more, the report says how many were shown.
`--days` (default 30) sets the staleness threshold. Read-only: it
prints a report and never writes to the repo.

## `contributors <owner/repo> [--since <date>]`

Summarize contributors from commit history: who committed, how many
commits each, and the date range of their activity. Commits from an email
not linked to a GitHub account fall back to the commit author name.
Without `--since`, the latest 300 commits are covered.

```sh
maintainer-kit contributors mq050831/maintainer-kit
maintainer-kit contributors facebook/react --since 2026-01-01
maintainer-kit contributors mq050831/maintainer-kit --json
```

`--since` takes an ISO date (`YYYY-MM-DD`); only commits on or after
that date count. Output is a ranked table (most commits first).

## `health <owner/repo>`

A repo health scorecard, 0–100, across four areas worth 25 points each:

- **Documentation**: README, license (SPDX known), CONTRIBUTING guide, code of conduct.
- **Automation**: CI workflow files, issue templates, pull request template.
- **Responsiveness**: median time to first response on a sample of recent issues, and how much is stale.
- **Community**: open/closed issue and PR ratio, and bus factor: the top contributor's share of counted commits (over 50% is flagged as a risk).

```sh
maintainer-kit health mq050831/maintainer-kit
maintainer-kit health facebook/react --json
```

Read-only. The counts come from the GitHub API; when the search API
refuses a repo (it returns 422 for some large public repos), open counts
fall back to the capped list fetch and the report says so instead of
pretending the numbers are exact.

## `first-issue <owner/repo> [--limit <n>]`

Rank open issues by how approachable they are for a first-time
contributor, most approachable first (default: top 10). Issues labeled
`good first issue` / `help wanted` / `beginner-friendly` rank up; short,
well-described bodies and quiet threads (few comments) rank up; security
labels, very long bodies, many comments, and stale issues rank down.
Each entry explains its score so the ranking is checkable.

```sh
maintainer-kit first-issue facebook/react --limit 5
maintainer-kit first-issue mq050831/maintainer-kit --json
```

Read-only.

## `doctor [--json]`

Verify the local setup before doing real work: a checklist with
pass / warn / fail per item and a fix hint for anything that warns or
fails.

```sh
maintainer-kit doctor
maintainer-kit doctor --json
```

It checks:

- **GitHub token**: calls the rate-limit endpoint
  (`GET /rate_limit`) and reports remaining/limit/reset. With no token
  it warns ("no token (public data only, 60 req/h)") instead of
  failing, since public data still works. A rejected token fails.
- **Config file**: the nearest `.maintainerkit.json` (searched upward
  from the working directory) must be valid JSON. With no file it warns
  and reports "no config file, using defaults".
- **Node.js and npm**: Node must be 22.18 or later; `npm --version`
  must succeed. A missing npm only warns (everything but `audit`
  works without it).
- **Cache directory**: when `MAINTAINER_KIT_CACHE_DIR` is set, the
  directory must be writable (checked by writing and removing a probe
  file). Unset means caching is off, which is fine.

Read-only, except for the probe file it writes and immediately removes
inside the configured cache directory. The token is never printed.

## `config init [--force] [--json]`

Scaffold a commented `.maintainerkit.json` in the current directory,
pre-filled with the defaults plus a `_comment` field explaining each
key briefly. Edit the values to customize the tool (see
[configuration](configuration.md)).

```sh
maintainer-kit config init
maintainer-kit config init --force   # overwrite an existing file
```

Refuses to overwrite an existing `.maintainerkit.json` without
`--force`, so a hand-tuned config is never clobbered by accident. The
scaffolded file loads exactly like the defaults. `_comment` is
documentation only and ignored by the loader.

## `weekly <owner/repo> [--json]`

One combined weekly digest: the health scorecard, the stale report,
and the contributor summary in a single Markdown document.

```sh
maintainer-kit weekly mq050831/maintainer-kit
maintainer-kit weekly facebook/react --json
```

Read-only. It makes the same GitHub calls as `health`, `stale`, and
`contributors` (same staleness thresholds from `.maintainerkit.json`,
same all-time contributor window as `contributors` without `--since`),
and renders the three sub-reports under `## Health`, `## Stale`, and
`## Contributors` headings. With `--json` the three sub-reports are
printed as one object (`repo`, `health`, `stale`, `contributors`,
`contributorsWindow`).

## `release <owner/repo> [--since <tag>] [--version <vX.Y.Z>] [--dry-run] [--apply]`

Create a GitHub release from generated release notes: the tag and the
title are the version, the body is the same grouped notes
`release-notes` produces (features / fixes / docs / other, breaking
changes, contributors with first-time callouts, compare link).

```sh
maintainer-kit release mq050831/maintainer-kit --since v0.1.0 --version v0.2.0            # dry run: shows what would be created
maintainer-kit release mq050831/maintainer-kit --since v0.1.0 --version v0.2.0 --apply    # create the release
maintainer-kit release mq050831/maintainer-kit --version v0.2.0 --apply --json
```

`--version` is required: it names the tag and the release title.
`--since` sets the range the notes cover (merged PRs after that tag);
without it, all recent merged PRs are covered. If `--since` names a
tag that doesn't exist, the CLI warns on stderr and covers all merged
PRs instead. Check the tag name or drop `--since`.

Dry run is the default: it prints the exact tag, title, and body that
would be created and creates nothing. `--apply` creates the release
via the GitHub API and needs a token with repo scope; without one it
fails before doing any work. `--dry-run` wins over `--apply`, so
`--apply --dry-run` is a safe preview.

## `dashboard <owner/repo> [--out <file>] [--audit] [--json]`

Generate a self-contained static HTML dashboard for a repo: health score
gauge (CSS conic-gradient), top-contributors bar chart (canvas, inline
JS), stale items, recent merged PRs, activity timeline, top reviewers,
label distribution, achievements preview, a quick-actions card, and,
with `--audit`, the local checkout's dependency audit. The HTML has
inline CSS/JS only and loads no external resources, so it opens from
disk. It follows the brand palette in `docs/design.md` (navy/teal/amber,
dot-grid background, card sections, embedded PNG icons, no emoji, no
SVG). The page is interactive: a theme toggle (light/dark), view tabs
(Overview / Contributors / Stale / PRs / Activity), stale-list filters
(All / Issues / PRs), contributor sorting (commits / PRs / score),
per-card collapse buttons, export-to-JSON, print, and copy-summary
buttons. The footer shows the maintainer-kit version and generation
time. Reference screenshots:
`docs/assets/dashboard-screenshot-light.png` (light) and
`docs/assets/dashboard-screenshot-dark.png` (dark). Without `--out` it
prints to stdout; `--json` prints the dashboard data object instead of
HTML. The merged-PRs diff column shows `—` when the list endpoint did
not return diff stats (the list API never returns them).

```sh
maintainer-kit dashboard facebook/react --out dashboard.html
maintainer-kit dashboard mq050831/maintainer-kit --out dashboard.html --audit
```

Read-only (writes only the `--out` file). Fetching a large repo can take
~30s of API calls; set `MAINTAINER_KIT_CACHE_DIR` to reuse responses
across runs.

## `review-queue <owner/repo> [--limit <n>] [--json]`

Rank open PRs by review urgency so a maintainer knows what to review
first. Score = age (capped 30) + days untouched (capped 14) + diff size
(capped 10) + review state (no reviews +15, comments only +8, changes
requested +5, approved −20) + checks (failing +12, pending +2). Only the
`--limit` oldest-waiting PRs are ranked (default 30): each one needs its
own reviews + check-status calls, and ranking 1,000 open PRs would take
minutes and burn the rate limit.

```sh
maintainer-kit review-queue facebook/react
maintainer-kit review-queue facebook/react --limit 10 --json
```

Read-only.

## `milestone <owner/repo> [--milestone <title>] [--json]`

Progress report for open milestones: percent complete (whole %, 0/0
reports 0%), open/closed counts, and due status: `overdue` (past due),
`due-soon` (due in 0–7 days), `on-track` (more than 7 days out), or
`no-due-date`. `--milestone <title>` reports only that milestone.

```sh
maintainer-kit milestone facebook/react
maintainer-kit milestone facebook/react --milestone 19.0.0
```

Read-only.

## `labels [sync] <owner/repo> [--apply] [--dry-run] [--json]`

Sync the label set from `.maintainerkit.json` (`labels` section, see
[configuration.md](configuration.md)) to the repo: create missing labels,
update colors/descriptions that differ, leave matching labels alone.
Dry run by default; `--apply` writes (needs a token). `--dry-run` wins
over `--apply`.

```sh
maintainer-kit labels facebook/react            # dry run: what would change
maintainer-kit labels sync owner/repo --apply   # create/update the labels
```

## `achievements <owner/repo> [--since <ISO date>] [--json]`

Contributor achievements earned from commit + merged-PR history: First
PR, Ten PRs, Reviewer (5+ reviews, only when review data is available),
Bug Hunter (3+ bug PRs), Docs Hero (3+ docs PRs), Streak Keeper (7+
consecutive commit days), Night Owl (5+ commits 00:00–04:59 UTC),
Weekend Warrior (5+ Sat/Sun commits), Comeback Kid (90+ day gap, then
a new commit). Rendered as a Markdown badge table. Day/hour rules use
UTC fields of GitHub's timestamps, not each contributor's local time.

```sh
maintainer-kit achievements facebook/react --since 2026-11-01
```

Read-only.

## `leaderboard <owner/repo> [--since <ISO date>] [--season <days>] [--json]`

Ranked contributor board. Points = commits × 1 + merged PRs × 5 +
reviews × 2. Tiers: Core (≥50), Regular (≥20), Rising (≥8), Newcomer
(<8). `--season <days>` ranks the last N days; `--since <ISO date>`
ranks since that date.

```sh
maintainer-kit leaderboard facebook/react --season 30
```

Read-only.

## `demo [command] [--json] [--out <file>]`

Offline demo mode: runs the read-only commands against built-in fixture
data. No network, no token. The fastest way to see what the tool does.
Bare `demo` prints the list of demo commands.

```sh
maintainer-kit demo                 # list the demo commands
maintainer-kit demo health          # health scorecard on fixture data
maintainer-kit demo pr-review       # PR review of fixture PR #42
maintainer-kit demo discussions     # unanswered/stale discussions on fixture data
maintainer-kit demo stale --close   # close plan preview (dry run)
maintainer-kit demo triage --close-duplicates  # what would close as a duplicate
maintainer-kit demo dashboard --out demo.html
maintainer-kit demo ai-review       # hybrid review of fixture PR #42
maintainer-kit demo ask "can we release v1.2.0?"  # routed assistant answer
maintainer-kit demo semantic-triage # TF-IDF clusters and reply drafts
```

The 22 demo subcommands are `pr-review`, `triage`, `release-notes`,
`stale`, `contributors`, `health`, `first-issue`, `audit`, `weekly`,
`labels`, `achievements`, `leaderboard`, `discussions`, `dashboard`,
`release-ready`, `ask`, `ai-review`, `semantic-triage`, `codeowners`,
`response-time`, `review-queue`, and `insights`. `demo pr-review` and
`demo ai-review` review fixture PR #42 by default; pass a number to
review another fixture PR. `demo ask` takes a question in English or
Chinese.

`--apply` is refused in demo mode (it is read-only by design), as are
`pr-review --comment` and `release-notes --write`. `demo stale --close`
and `demo triage --close-duplicates` show the dry-run preview instead
of silently ignoring the flags.

## `motivate [--seed <n>] [--json]`

Print one random encouragement line for maintainers, from a fixed
offline list. `--seed <n>` prints a reproducible line for that seed.

```sh
maintainer-kit motivate
maintainer-kit motivate --seed 7
```

## `--version`

Print the version plus today's maintainer tip (rotates daily).

```sh
maintainer-kit --version
# maintainer-kit 1.2.0
# Tip: Close with a reason, not just a click. A one-line explanation prevents the same issue twice.
```

The tip rotates daily, so the line after the version changes each
day.

## `trends <owner/repo> [--weeks <n>] [--json]`

Activity trends over time: commits, PRs opened, and issues opened per
week over the last N weeks (default 8, max 52), rendered as plain-text
bar charts: one chart per metric, oldest week first. Weeks are counted
back from today, so the last week is the current (partial) week.

```sh
maintainer-kit trends facebook/react
maintainer-kit trends mq050831/maintainer-kit --weeks 4
maintainer-kit trends facebook/react --json
```

`--weeks` takes a positive integer (1–52). Read-only. Commits come
from the latest 300 and issues/PRs from the 500 newest, so on very
active repos the counts are lower bounds and the report says so
instead of pretending the numbers are exact. An empty repo prints
all-zero charts, not an error.

## `compare <owner/repo> <owner/repo> [--json]`

Side-by-side health comparison of two repos: health score (with the
four area scores), open issues/PRs, stale counts, top contributor and
top contributor share, median first response, license, and CI
workflows, printed as one table, plus the higher health score and an
audit summary. It reuses the `health`, `stale`, and `contributors`
logic, so the numbers match those commands.

```sh
maintainer-kit compare facebook/react microsoft/vscode
maintainer-kit compare facebook/react microsoft/vscode --json
```

Both arguments must be `owner/repo` (a GitHub URL works too), and they
must be two different repos. Passing the same repo twice is an error.
Read-only. The audit summary is the hygiene signals the health check
already gathers (license, README, CI workflows); a full dependency
audit needs a local checkout, so run `maintainer-kit audit` in each
repo's checkout for that.

## `deps [--dir <path>] [--json]`

Dependency freshness for the local project: direct dependencies and
devDependencies from `package.json`, current versions from
`package-lock.json` (or `node_modules` when there is no lock file),
and wanted/latest versions from the npm registry. Only direct
dependencies are listed; transitive ones are out of scope.

```sh
maintainer-kit deps
maintainer-kit deps --dir ../some-other-project --json
```

The report includes:

- **Freshness score 0–100**: up-to-date dependencies score 100,
  minor-behind 60, major-behind 20, averaged over dependencies whose
  status is known. It is `n/a` when nothing is known (registry
  unreachable) or there are no direct dependencies.
- **Outdated table**: current, wanted (highest version satisfying the
  declared range), and latest for each outdated package, with the
  update classed as `minor` or `major`.
- **Registry failure warning**: if the registry cannot be reached, the
  report says so and that it is incomplete, instead of silently
  showing everything as up to date (same rule as `audit`). The
  registry base URL can be overridden with
  `MAINTAINER_KIT_NPM_REGISTRY` (default: https://registry.npmjs.org).

`--dir` must be an existing directory containing a `package.json`;
otherwise the command fails with a clear error. Read-only: it prints
a report and never writes to the project.

## `insights <owner/repo> [--since <ISO date>] [--json]`

Maintainer insights for a repo, from commit history: bus factor,
contributor concentration, single-maintainer risk, and first-time vs
returning contributors in a window.

```sh
maintainer-kit insights facebook/react
maintainer-kit insights facebook/react --since 2026-11-01
maintainer-kit insights facebook/react --json
```

The report includes:

- **Bus factor**: the smallest number of top contributors whose
  commits together make up at least half of all commits: how many
  people the project cannot afford to lose at once.
- **Concentration**: top contributor share and top-3 share.
- **Single-maintainer risk**: `none` / `moderate` (top share ≥ 35%) /
  `high` (≥ 50%) / `critical` (≥ 80%). At `high` or `critical` the
  report carries a plain-language warning naming the contributor.
- **First-time vs returning**: contributors whose first commit (in
  the analysed history) falls inside the window count as first-time,
  the rest as returning. `--since` sets the window start (ISO date);
  without it, the last 90 days are used.

The analysis covers the latest 300 commits (the `listCommits` cap),
so on very active repos the counts are lower bounds and the report
says so. A contributor whose earlier commits fell outside that
window can look first-time. Read-only.

## `response-time <owner/repo> [--days <n>] [--sla-hours <n>] [--limit <n>]`

First-response SLA tracking: how long issues and PRs wait for a first
reply from someone other than the author. The report gives the median
and 90th percentile first-response time, the share of answered items
within the SLA target, a per-label breakdown (median and within-SLA
share per label), and a list of items still waiting for a first
response, oldest wait first.

```sh
maintainer-kit response-time facebook/react
maintainer-kit response-time facebook/react --days 7 --sla-hours 4
maintainer-kit response-time facebook/react --json
```

`--days` sets the window: only items created in the last N days count
(default 30). `--sla-hours` sets the SLA target in hours (default 24).
`--limit` caps the sample at the N newest items in the window (default
30), so each item needs one comments call, plus one reviews call for
sampled PRs, and a busy repo never triggers an unbounded walk. "First
response" means the first comment or review by someone other than the
item's author; a comment by the author (for example, adding details)
does not count, and neither does a draft (PENDING) review, which the
author cannot see. A bot commenting under its own account does count,
which the API cannot cheaply distinguish, so treat the numbers as a
responsiveness signal, not an exact human-response time. Items whose
first 10 comments are all from the author are reported as unanswered
rather than guessed at. Read-only.

## `codeowners <owner/repo> [--limit <n>]`

CODEOWNERS coverage: which changed files in open PRs lack an owner,
and who owns what. The report lists every sampled open PR with its
uncovered files, the full list of uncovered files, and a per-owner
table of changed files owned.

```sh
maintainer-kit codeowners facebook/react
maintainer-kit codeowners facebook/react --limit 10 --json
```

The CODEOWNERS file is read from `.github/CODEOWNERS`, `CODEOWNERS`,
or `docs/CODEOWNERS`, in that order (the order GitHub checks them).
Owners can be `@user`, `@org/team`, or an email address. Pattern
matching follows GitHub's rules: a pattern without a slash
matches the file name anywhere, a leading slash anchors to the repo
root, a trailing slash matches everything under a directory, `*`
matches within one directory, `**` matches across directories, and
the last matching rule wins. `--limit` caps the sample at the N
oldest-waiting open PRs (default 30), one files call per PR. When no
CODEOWNERS file exists, the report says so and every changed file
counts as uncovered. Read-only.

## `release-ready <owner/repo> [--version <vX.Y.Z>]`

Release readiness checklist: verify a repo is ready to ship before
cutting a release. It checks CI status on the default branch head,
branch protection on the default branch, CHANGELOG presence, open
blockers, and (with `--version`) that the tag does not already exist.

```sh
maintainer-kit release-ready facebook/react
maintainer-kit release-ready facebook/react --version v19.2.1
maintainer-kit release-ready facebook/react --json
```

Each check reports `pass`, `fail`, `warn`, or `unknown`, with a
one-line detail. The verdict is "ready to release" when no check
fails; warnings do not block a release but are listed so the
maintainer can decide. Open blockers are open issues or PRs carrying
a label matching `blocker` (for example, `blocker` or
`release-blocker`); labels that negate it (`non-blocker`,
`unblocker`, `not-blocker`) do not count. Branch protection counts
whether it comes from classic branch protection or a GitHub ruleset.
A check that cannot be measured reports `warn`
or `unknown` instead of passing or failing silently: no CI status
on the head commit, and branch protection that cannot be read
(for example, a token without permission) are both reported that
way. A CHANGELOG file counts in `.md`, `.txt`, `.rst`, or `.adoc`
form, or with no extension. Read-only.

## `ai-review <owner/repo> <pr-number> [--budget <n>]`

Hybrid PR review: the same rule-based review `pr-review` produces,
plus the AI layer around it. The PR context is compressed into a
packet (generated files dropped, remaining files ranked by risk
score, patches compacted to changed lines, secrets redacted in 7
categories, trimmed to the token budget), the changed files are
matched against CODEOWNERS, and every finding is grounding-checked
against the files actually changed, the labels that exist, and the
known owner handles.

```sh
maintainer-kit ai-review facebook/react 38547
maintainer-kit ai-review facebook/react 38547 --budget 900
maintainer-kit ai-review facebook/react 38547 --json
maintainer-kit demo ai-review       # offline, fixture PR #42
```

`--budget <n>` sets the context packet token budget. The default is
adaptive: capped at 80 percent of the raw context, at most 1,800
estimated tokens. The report prints the raw and compressed token
estimates, the compression ratio, the redaction count, and which
files were kept or dropped (and why), so the packet is auditable.
Token counts are bilingual estimates (latin text at about 4
characters per token, CJK at 1.5 tokens per character), not a
specific model tokenizer. The grounding section reports a score and
lists any intercepted ungrounded findings. No model is called; the
findings come from the deterministic rule engine. Read-only.

## `ask "<query>" [owner/repo]`

Natural-language assistant in English or Chinese. Keyword intent
routing over 16 routes (health, pr-review, triage, release-notes,
insights, review-queue, codeowners, response-time, release-ready,
discussions, benchmark, demo-overview, stale, contributors,
first-issue, weekly) picks the matching command, prints the routing
trace (matched phrases, chosen route, confidence), and runs it.

```sh
maintainer-kit ask "show me the repository health score" facebook/react
maintainer-kit ask "can we release v1.2.0?" mq050831/maintainer-kit
maintainer-kit ask "现在能不能发版？"        # no repo: demo fixtures
maintainer-kit demo ask "can we release v1.2.0?"
```

Without a repo argument the routed command runs offline on the demo
fixtures, so `ask` works with no network and no token. With a repo
it goes live through the GitHub API like the underlying command.
Routing is deterministic keyword matching with printed scores, not a
model: if a query routes somewhere unexpected, the trace shows which
phrases matched. Read-only.

## `semantic-triage <owner/repo>`

Bilingual TF-IDF triage of open issues. Each issue gets labels and a
priority from the same keyword rules as `triage`; on top of that,
issue titles and bodies are vectorized (light English stemming, CJK
unigram plus bigram tokens, title tokens weighted double) and
near-duplicates are grouped into clusters by cosine similarity. The
report ends with a reply draft for each issue that needs one:
duplicate-cluster members point at the tracked report, P0 and P1
issues get an investigation note naming their labels.

```sh
maintainer-kit semantic-triage facebook/react
maintainer-kit semantic-triage facebook/react --json
maintainer-kit demo semantic-triage   # offline fixture issues
```

Unlike title-only duplicate detection in `triage`, the TF-IDF
vectors read the body too, so two reports of the same crash with
different titles still cluster. Read-only: reply drafts are printed
for a human to send, never posted, and no labels are written (use
`triage --apply` for that).

## `benchmark [--json]`

Offline ablation benchmark for the AI layer. Four synthetic PR
archetypes plus redaction, grounding, retrieval, routing, and
release-gate suites, all measured by running the real algorithms on
deterministic fixtures. No network, no token, no model calls: the
same code always produces the same report.

```sh
maintainer-kit benchmark
maintainer-kit benchmark --json
```

Measured on 2026-12-12 (token budget 900 per PR):

| Suite | Baseline | Hybrid |
| --- | --- | --- |
| Context compression (mean saved, 4 scenarios) | Lockfile-only baseline: 48.1% (5,276 raw tokens to 2,468) | 85.1% (5,276 raw tokens to 691) |
| Duplicate retrieval (10 docs, 4 gold pairs) | Title Jaccard F1 0.000 | TF-IDF F1 1.000 |
| Secret redaction | Not applied | Recall 7/7 |
| Grounding interception | Not applied | Intercepted 8/8 |
| Intent routing | Not applied | Accuracy 12/12 |
| Release gates | Not applied | Expected verdict matched 6/6 |

These are fixture measurements, not field results on real
repositories, and token counts are estimates. The baseline honestly
wins one compression scenario (a dependency PR where dropping the
lockfile is nearly the whole saving); the report prints that note
next to the row instead of hiding it.

## `ci init [--force] [--json]`

Scaffold `.github/workflows/maintainer-kit.yml` in the current
directory: a GitHub Actions workflow that runs `health` and
`release-ready` weekly (Mondays 09:00 UTC) and on manual dispatch,
with read-only permissions (`contents`, `issues`, and
`pull-requests` read). It checks out maintainer-kit, builds it, and
prints both reports to the job log. It never comments, labels,
closes, or pushes anything.

```sh
maintainer-kit ci init
maintainer-kit ci init --force   # overwrite an existing workflow
```

Refuses to overwrite an existing workflow without `--force`, so a
hand-tuned file is never clobbered by accident. Commit the generated
file to enable it. This is a local file write; no token is needed to
scaffold it.

## `mcp`

Native MCP (Model Context Protocol) server: JSON-RPC 2.0 over stdio,
protocol version 2024-11-05, newline-delimited JSON, hand-rolled
with no MCP SDK and no new dependency. It exposes the 12 shared
maintainer tools (`maintainer_health`,
`maintainer_hybrid_pr_review`, `maintainer_semantic_triage`,
`maintainer_release_notes`, `maintainer_insights`,
`maintainer_review_queue`, `maintainer_codeowners`,
`maintainer_response_time`, `maintainer_release_ready`,
`maintainer_discussions`, `maintainer_ask`,
`maintainer_demo_overview`) to any MCP client.

```sh
maintainer-kit mcp
```

Client configuration (Cursor `.cursor/mcp.json`, Claude Desktop
`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "maintainer-kit": {
      "command": "node",
      "args": ["/path/to/maintainer-kit/dist/cli.js", "mcp"]
    }
  }
}
```

Each tool takes an optional `repo` argument (`owner/repo`) and an
optional `demo` flag. Without a repo, or with `demo` set, the tool
runs offline on the demo fixtures. With a repo it goes live through
the GitHub API using `GITHUB_TOKEN` / `GH_TOKEN` from the server
environment. Tools are read-only. The one live path that cannot
work without a token, Discussions over GraphQL, returns an honest
error result instead of invented data. `mcp` takes no `--json` flag;
the protocol itself is JSON.

## `studio [--port <n>]`

AI Studio: a local 6-tab web console for the AI layer, served on the
loopback interface. Tabs: PR Review (hybrid review of the fixture
PR), Semantic Triage (duplicate clusters and reply drafts),
Assistant (ask questions in English or Chinese), Dashboard (health
scorecard), MCP Tools (the 12 tools with a tester that calls the
real MCP handler), and Benchmark (the measured ablation table plus
a guardrail sandbox that redacts pasted text with the stage 1
redactor).

```sh
maintainer-kit studio              # http://127.0.0.1:4173
maintainer-kit studio --port 8080
```

Everything runs offline on the demo fixtures through the same shared
tool layer the CLI and MCP server use, so the numbers match those
surfaces exactly. The page is one self-contained HTML document with
inline CSS and JS, a canvas health gauge, and a light/dark theme
toggle. No external requests, no model calls. Stop it with Ctrl+C.
`studio` takes no `--json` flag; it serves a page plus a small JSON
API (`/api/ask`, `/api/mcp`, `/api/guardrail`, `/api/benchmark`,
`/api/tools`).
