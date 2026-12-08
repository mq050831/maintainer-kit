<p align="center">
  <img src="docs/assets/logo.png" alt="maintainer-kit logo" width="120" height="120">
</p>

<h1 align="center">maintainer-kit</h1>

<p align="center">
  <a href="https://github.com/mq050831/maintainer-kit/actions/workflows/maintainer.yml">CI</a> |
  <a href="LICENSE">License: MIT</a> |
  <a href="https://nodejs.org/">Node.js ≥ 22</a> |
  <a href="https://github.com/mq050831/maintainer-kit">GitHub</a>
</p>

<p align="center">
  <img src="docs/assets/banner.png" alt="maintainer-kit: a watercolor squirrel on a branch in a misty teal forest at dusk" width="100%">
</p>

<p align="center"><strong>A small, dependency-free CLI that automates the jobs open-source maintainers repeat every week.</strong></p>

## Quick start

Requires Node.js 22 or later.

```sh
git clone https://github.com/mq050831/maintainer-kit.git
cd maintainer-kit
npm install
npm run build
npm link   # or run: node dist/cli.js <command>
```

Try it in 30 seconds (no token, no network):

```sh
maintainer-kit demo health
```

Demo mode runs every read-only command against built-in fixture data, so
you can see the tool work before pointing it at a real repo. Real output:

```text
# Repo health — demo/maintainer-kit

**Overall score: 85/100**

| Area | Score | Notes |
| --- | ---: | --- |
| documentation | 25/25 | README present (+10). License present (MIT) (+8). CONTRIBUTING guide present (+4). Code of conduct present (+3). |
| automation | 25/25 | 2 CI workflows found (+12). Issue templates present (+7). Pull request template present (+6). |
| responsiveness | 14/25 | Median first response 6h (<= 24h) (+12). 2 of 7 open items stale (29%) (+2). |
| community | 21/25 | 92% of issues/PRs closed (+12). Top contributor wrote 50% of commits (+9). |
```

## Feature showcase

Six feature areas covering all 25 commands.

| | Feature | What it does | Commands |
| --- | --- | --- | --- |
| <img src="docs/assets/icons/review.png" width="48" height="48" alt="Review"> | **Review** | Summarize a PR diff: risk areas, test gaps, breaking changes, a verdict, and suggested reviewers. | `pr-review`, `review-queue` |
| <img src="docs/assets/icons/triage.png" width="48" height="48" alt="Triage"> | **Triage** | Label and prioritize open issues by keyword severity, flag near-duplicates, and surface good first issues. | `triage`, `first-issue`, `stale` |
| <img src="docs/assets/icons/release.png" width="48" height="48" alt="Releases"> | **Releases** | Grouped release notes with contributors and breaking changes, changelog output, and GitHub releases. | `release-notes`, `release` |
| <img src="docs/assets/icons/health.png" width="48" height="48" alt="Health"> | **Health** | A 0–100 repo health scorecard across documentation, automation, responsiveness, and community, plus dependency audits. | `health`, `audit`, `doctor`, `weekly` |
| <img src="docs/assets/icons/achievements.png" width="48" height="48" alt="Achievements"> | **Achievements** | Contributor badges, a ranked leaderboard with tiers, and a daily encouragement line. | `achievements`, `leaderboard`, `motivate`, `contributors` |
| <img src="docs/assets/icons/dashboard.png" width="48" height="48" alt="Dashboard"> | **Dashboard** | A self-contained static HTML dashboard: health gauge, contributor chart, weekly trends chart, stale items, recent merged PRs, with no external requests. | `dashboard`, `demo` |

Brand assets and palette: see [docs/design.md](docs/design.md).

## Feature tour

<p align="center">
  <img src="docs/assets/banner-glass.png" alt="maintainer-kit: a watercolor red squirrel on a mossy branch in a misty forest at dusk" width="100%">
</p>

The repo's visuals follow a natural, understated direction: a
watercolor squirrel in muted teal and warm amber on deep navy, with
plenty of empty space and no text inside the artwork itself. The
squirrel is the same mark as the logo. Only the treatment changes
between the line-art logo and the watercolor scenes.

<p align="center">
  <img src="docs/assets/features-strip.png" alt="Six feature panels on deep navy: review, triage, releases, health, achievements, dashboard, with the line-art squirrel logo" width="100%">
</p>

*Six panels, one per feature area: review, triage, releases,
health, achievements, and the dashboard.*

### The dashboard

The `dashboard` command renders a self-contained static HTML page with
inline CSS/JS only. No external requests, so it opens from disk or any
static host. It shows a health-score gauge, a contributor bar chart,
stale issues and PRs, recent merged PRs, an activity timeline, top
reviewers, label distribution, an achievements preview, a quick-actions
card, and, with `--audit`, the local checkout's dependency audit.
The page is interactive: a theme toggle (light/dark), view tabs
(Overview / Contributors / Stale / PRs / Activity), stale-list filters,
contributor sorting, per-card collapse buttons, and Export JSON, Print,
and Copy summary buttons. The footer records the maintainer-kit version
and the time the dashboard was generated. The dashboard itself is
styled in the same Liquid Glass language: glass cards over a soft
gradient, with the teal and amber accents carrying the brand.

| Light theme | Dark theme |
| --- | --- |
| <img src="docs/assets/dashboard-screenshot-light.png" alt="maintainer-kit dashboard in the Liquid Glass style, light theme: health gauge, contributor chart, stale items, and recent merged PRs" width="100%"> | <img src="docs/assets/dashboard-screenshot-dark.png" alt="maintainer-kit dashboard in the Liquid Glass style, dark theme: health gauge, contributor chart, stale items, and recent merged PRs" width="100%"> |
| Light theme: glass cards on a light gradient, health gauge, view tabs (Overview / Contributors / Stale / PRs / Activity), and Export JSON, Print, and Copy summary buttons under the header | Dark theme: the same glass cards on deep navy, with the "Dark mode" theme toggle in the header switching between the two |

The tabs are live views of the same page:

| Contributors tab | Stale tab |
| --- | --- |
| <img src="docs/assets/dashboard-tab-contributors.png" alt="maintainer-kit dashboard, Contributors tab: ranked contributor table with the sort control, glass cards, light theme" width="100%"> | <img src="docs/assets/dashboard-tab-stale.png" alt="maintainer-kit dashboard, Stale tab: stale issues and PRs list with the age and threshold filters, glass cards, light theme" width="100%"> |
| Contributors tab: ranked contributor table with the sort control (Commits / PRs / Score) and a canvas bar chart | Stale tab: stale issues and PRs with the All / Issues / PRs filters, capped at 25 rows per list |

```sh
maintainer-kit dashboard mq050831/maintainer-kit --out dashboard.html
```

## maintainer-kit vs the alternatives

No other tool is named or rated here: the comparison is against doing
the same jobs manually in the GitHub UI, which is the baseline every
maintainer already knows.

| Task                     | By hand / in the GitHub UI                                                     | With maintainer-kit                                                                                                                  |
| ------------------------ | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| Review a PR              | Read the whole diff, check test coverage yourself, guess who should review it  | One command: risk areas, test gaps, breaking changes, a verdict, and suggested reviewers from recent committers on the touched files |
| Triage new issues        | Open each issue, decide labels and priority, spot duplicates by memory         | Keyword rules label and prioritize in one pass, near-duplicates flagged, dry run first so nothing is written until you say so        |
| Write release notes      | Collect merged PRs, group them, credit contributors, remember breaking changes | Grouped notes with contributors and first-time callouts, plus a changelog section you can prepend to `CHANGELOG.md`                  |
| Judge repo health        | Eyeball the README, CI setup, and stale queue across several pages             | A 0–100 scorecard across documentation, automation, responsiveness, and community, with the raw signals printed underneath           |
| See the week at a glance | Assemble status from the issues page, the PR page, and commit history          | `weekly` prints one digest; `dashboard` writes one static HTML page you can open or host anywhere                                    |
| Try before installing    | Clone a tool, find a token, point it at a repo                                 | `maintainer-kit demo <command>` runs offline on fixture data. No token, no network                                                   |

## FAQ

Short answers to common questions.

**Do I need a GitHub token?**
No. For public repos, reads of public data work unauthenticated. You
need a token for private repos, and for anything that writes back:
`pr-review --comment`, `triage --apply`, `release --apply`, and
`labels --apply` (repo scope). `doctor` checks your token and reports
its remaining rate limit.

**Does it work offline?**
`demo` mode is fully offline: every read-only command runs on built-in
fixture data with no network and no token. Live commands call the
GitHub API, so they need network. `audit` is the mixed case: the
license scan of `node_modules` is fully local, but `npm audit` and
`npm outdated` query the npm registry. If the registry is
unreachable, the report warns that the counts are incomplete instead
of reporting zero.

**Does it work on private repos?**
Yes, with a `GITHUB_TOKEN` that has repo scope. The commands are the
same; only the token changes.

**How much does it cost?**
Nothing. maintainer-kit is MIT-licensed, has zero runtime
dependencies, and makes no paid API calls. The only cost is your own
GitHub API rate limit, which `doctor` reports.

**How are the scores computed?**
Everything is rule-based and printed in the output, so you can check
it. The health scorecard is four areas worth 25 points each:
documentation (README +10, license +8, CONTRIBUTING +4, code of
conduct +3), automation (CI workflows, issue and PR templates),
responsiveness (median time to first response, stale share), and
community (closure rate, bus factor). Leaderboard points are
commits × 1 + merged PRs × 5 + reviews × 2. The review queue ranks
open PRs by age, wait time, size, review state, and check status.
There is no hidden model and no hidden heuristic.

**Does it change anything on GitHub by default?**
No. Every command is read-only unless you opt in. Only these write,
and only when asked: `triage --apply` (labels),
`pr-review --comment` (PR comment),
`triage --close-duplicates --apply` (close duplicates),
`release --apply` (creates a GitHub release),
`release-notes --write <file>` (CHANGELOG),
`labels --apply` (create/update repo labels),
`config init` (writes `.maintainerkit.json`),
`dashboard --out` / `demo dashboard --out` (write an HTML file).
All writes need a token.

**Can I get machine-readable output?**
Yes. Every command accepts `--json` and prints one JSON object
instead of Markdown, so you can pipe results into `jq` or another
tool. The shape is the same data the Markdown renderer uses.

**Can I use it in CI without a token?**
Yes for public repos: reads work unauthenticated at 60 requests/hour.
The repo's own workflow (`.github/workflows/maintainer.yml`) passes
the built-in `GITHUB_TOKEN` secret instead, which raises the limit to
5,000/hour and is required for the write steps (`triage --apply`,
`pr-review --comment`). Copy that file into any repo to get the same
workflow.

**What happens on a repo with more than 1,000 open issues or PRs?**
List fetches stop at 10 pages × 100 items = 1,000 (GitHub returns
422 past page 10 on large datasets), so `triage` and `stale` work on
the 1,000 most recently updated items. `health` counts come from the
search API where possible and fall back to the capped list fetch, saying so in the report, when search refuses a repo. There is no
flag to page further; it is a GitHub API limit, not a tool setting.

**Does it cache API responses?**
Only if you ask: set `MAINTAINER_KIT_CACHE_DIR` and GET responses are
cached for one hour (`MAINTAINER_KIT_CACHE_TTL_MS` overrides the TTL).
Cache entries are keyed per token, so a response fetched with one
token is never served to a run using a different token (or none).
Caching is off by default.

**Does it support GitHub Enterprise?**
No. The CLI talks to `api.github.com` only; there is no flag or
environment variable to point it at another host. (The `GitHub`
client class has a `baseUrl` option in code, for tests. It is not
exposed through the CLI.)

**Why does demo mode show a fictional repo?**
`demo` runs against built-in fixture data for `demo/maintainer-kit`: merged and open PRs, open issues, commits, health signals, an audit report, and existing labels, so the output has exactly the same shape as a live run. It is the fastest way to learn the commands,
check a flag, or paste an example into docs, with no network and no
token.

## Who is it for

Four kinds of users.

- **Solo maintainer**: the morning queue (new PRs, issues to label,
  a release to write, dependencies to audit) becomes a few commands
  you run before coffee, with a dry run before anything is written.
- **Small team**: `review-queue` ranks what needs a human first,
  `health` and `weekly` give the whole team one shared picture of the
  repo, and `labels sync` keeps everyone's labels consistent.
- **Open-source project**: `first-issue` ranks approachable issues
  for newcomers, `achievements` and `leaderboard` recognize
  contributors, and `release-notes` credits first-time contributors
  by name.
- **New contributor**: `demo` mode lets you explore every command
  offline with no token, and `doctor` tells you exactly what is
  missing from your setup and how to fix it.

## Why this exists

Maintaining a popular open-source project is mostly triage, not coding.
Every morning there is a queue: new PRs to review, issues to label and
prioritize, a release to write up, dependencies to audit, stale threads
to close, and contributors to recognize. Each job is small; together
they eat the day. The longer they wait, the more the project feels
abandoned to its users.

maintainer-kit turns that queue into a few commands. It is deliberately
boring: rule-based, transparent, and read-only by default. Every
decision it makes can be explained in one line ("this PR touches an
auth path", "this issue mentions data loss, so it's P0"), and nothing
is written back to GitHub unless you ask with `--apply`. It is the
kind of tool a maintainer runs before coffee, trusts because it shows
its work, and hands to a new co-maintainer on day one.

It was built for maintainers who review PRs, triage issues, and ship
releases on widely used projects. It supports the same workflow OpenAI's
[Codex for Open Source](https://developers.openai.com/community/codex-for-oss)
program is designed to support: giving maintainers leverage so they can
spend their time on the decisions only a human can make, instead of the
bookkeeping around them.

## What it does

All 25 commands. Read-only by default; only the listed flags write.

| Command | What it does |
| --- | --- |
| `pr-review <owner/repo> <n> [--comment]` | Summarizes a PR diff: files changed, risk areas (security-sensitive files, migrations, lockfiles, large diffs, CI changes), test gaps, breaking changes, a verdict, and suggested reviewers from recent committers on the touched files. `--comment` posts the review as a PR comment (needs a token). |
| `triage <owner/repo> [--apply] [--dry-run] [--close-duplicates]` | Labels and prioritizes open issues from title/body keywords (security: P0, crash/data loss: P0, bug: P1, performance: P1, feature: P2, docs/question: P3), flags near-duplicates, and honors custom label rules from `.maintainerkit.json`. `--dry-run` (default) previews; `--apply` writes the labels back to GitHub. `--close-duplicates` with `--apply` closes issues that duplicate an older one (score ≥ 0.8). |
| `release-notes <owner/repo> [--since <tag>] [--version <vX.Y.Z>] [--changelog] [--write <file>]` | Groups merged PRs since a tag into Features / Bug fixes / Documentation / Other, with a breaking-changes section, a contributors list with first-time callouts, and a compare link. `--changelog` renders a Keep-a-Changelog-style section for `CHANGELOG.md`; `--write <file>` prepends it to the file (never duplicates a version). |
| `audit [--dir <path>]` | Runs `npm audit` and `npm outdated` and summarizes vulnerabilities by severity with CVE-level detail (advisory title, URL, affected range, fix available), fix suggestions, major/minor updates, and a license summary from `node_modules`. Warns instead of reporting zero when the registry is unreachable. |
| `stale <owner/repo> [--days-issue <n>] [--days-pr <n>] [--close] [--apply]` | Lists open issues and PRs gone quiet past the configured thresholds (defaults: 30 days for issues, 14 for PRs), skipping exempt labels. `--close` lists exactly what would be closed (dry run by default); `--apply` posts a comment and closes them (needs a token). |
| `contributors <owner/repo> [--since <date>]` | Ranks contributors from commit history: commit counts and first/last seen dates. |
| `health <owner/repo>` | Repo health scorecard (0–100) across documentation, automation, responsiveness, and community: README/license/CONTRIBUTING, CI workflows, templates, stale counts, bus factor, open/closed ratio, median time to first response. |
| `first-issue <owner/repo> [--limit <n>]` | Ranks open issues by approachability for newcomers: good-first-issue/help-wanted labels, short well-described bodies, few comments; security labels and stale issues rank down. |
| `doctor [--json]` | Verifies the setup: GitHub token (rate-limit call, remaining/limit/reset), config file, Node ≥ 22.18 and npm, cache directory writable. Pass/warn/fail per item with a fix hint. |
| `config init [--force] [--json]` | Scaffolds a commented `.maintainerkit.json` in the current directory from the defaults. Refuses to overwrite an existing file without `--force`. |
| `weekly <owner/repo> [--json]` | One combined digest: the health scorecard, the stale report, and the contributor summary in a single Markdown document. Read-only. |
| `release <owner/repo> [--since <tag>] [--version <vX.Y.Z>] [--dry-run] [--apply]` | Creates a GitHub release from generated release notes (tag and title are the version). Dry run by default; `--apply` creates it (needs a token). |
| `dashboard <owner/repo> [--out <file>] [--audit]` | Self-contained static HTML dashboard: health gauge, contributors bar chart, stale items, recent merged PRs, optional local dependency audit. Inline CSS/JS only. No external requests. |
| `review-queue <owner/repo> [--limit <n>]` | Open PRs ranked by review urgency (age, wait time, size, review state, check status). Ranks the `--limit` oldest-waiting PRs (default 30). |
| `milestone <owner/repo> [--milestone <title>]` | Progress of open milestones: percent complete, open/closed counts, due status (overdue / due-soon / on-track / no due date). |
| `labels [sync] <owner/repo> [--apply]` | Syncs the `labels` section of `.maintainerkit.json` to the repo (create missing, update mismatched). Dry run by default; `--apply` writes (needs a token). |
| `achievements <owner/repo> [--since <date>]` | Earned contributor badges: First PR, Ten PRs, Reviewer, Bug Hunter, Docs Hero, Streak Keeper, Night Owl, Weekend Warrior, Comeback Kid. |
| `leaderboard <owner/repo> [--since <date>] [--season <days>]` | Ranked contributor board with tiers (Core / Regular / Rising / Newcomer). Points = commits × 1 + PRs × 5 + reviews × 2. |
| `demo [command]` | Offline demo of the read-only commands on fixture data. No network, no token. The fastest way to see the tool work. |
| `motivate [--seed <n>]` | A random encouragement line for maintainers. `--version` prints the version plus today's maintainer tip. |
| `trends <owner/repo> [--weeks <n>]` | Activity trends: commits, PRs opened, and issues opened per week over the last N weeks (default 8), with ASCII bar charts. Also feeds the Trends chart in the dashboard. |
| `compare <owner/repo> <owner/repo>` | Side-by-side health comparison of two repos: health score and areas, open issues/PRs, stale counts, top contributors, median first response, license, CI workflows. |
| `deps [--dir <path>]` | Dependency freshness for a local project: outdated direct dependencies with current / wanted / latest versions and a 0–100 freshness score. Warns instead of reporting clean when the npm registry is unreachable. |
| `insights <owner/repo> [--since <date>]` | Maintainer insights: bus factor, contributor concentration (top contributor and top-3 share), single-maintainer risk warning, first-time vs returning contributor ratio. |

Read-only by default. Only these write, and only when asked: `triage --apply` (labels), `pr-review --comment` (PR comment), `triage --close-duplicates --apply` (close duplicates), `stale --close --apply` (close stale items), `release --apply` (creates a GitHub release), `release-notes --write <file>` (CHANGELOG), `labels --apply` (create/update repo labels), `config init` (writes `.maintainerkit.json`), `dashboard --out` / `demo dashboard --out` (write an HTML file). All writes need a token. See [docs/commands.md](docs/commands.md) for the full command
reference and [docs/configuration.md](docs/configuration.md) for the
optional `.maintainerkit.json` config file.

## What's new

The last two releases, at a glance. Full detail is in [CHANGELOG.md](CHANGELOG.md).

| Version | Highlights | Tests |
| --- | --- | --- |
| v0.3.0 | Natural watercolor brand: a new line-art squirrel logo and watercolor hero banner replace the geometric mark and Liquid Glass banner; the dashboard header uses the new logo. Activity trends (`trends`) and a Trends chart in the dashboard; repo comparison (`compare`); dependency freshness (`deps`); maintainer insights (`insights`) with bus factor and single-maintainer risk. Stale cleanup (`stale --close`): dry-run list by default, `--apply` closes with a comment. | 519 passing offline |
| v0.2.0 | Static HTML dashboard (`dashboard`), PR review queue (`review-queue`), milestone progress (`milestone`), label sync (`labels`). Contributor fun: achievements (`achievements`), leaderboard (`leaderboard`), `motivate`, and a daily tip in `--version`. Offline demo mode (`demo`): try every read-only command with no network and no token. PNG brand assets (logo, banner, feature icons) and light/dark dashboard screenshots, plus a Liquid Glass banner (`banner-glass.png`) and features strip (`features-strip.png`). | 453 passing offline |

## Usage

Demo mode runs every read-only command against fixture data:

```sh
maintainer-kit demo health
# Repo health — demo/maintainer-kit
#
# **Overall score: 85/100**
#
# | Area | Score | Notes |
# | --- | ---: | --- |
# | documentation | 25/25 | README present (+10). License present (MIT) (+8). CONTRIBUTING guide present (+4). Code of conduct present (+3). |
# | automation | 25/25 | 2 CI workflows found (+12). Issue templates present (+7). Pull request template present (+6). |
# | responsiveness | 14/25 | Median first response 6h (<= 24h) (+12). 2 of 7 open items stale (29%) (+2). |
# | community | 21/25 | 92% of issues/PRs closed (+12). Top contributor wrote 50% of commits (+9). |

maintainer-kit demo leaderboard
# Leaderboard — demo window
#
# Total contributors: 4
#
# | # | Contributor | Points | PRs | Commits | Reviews | Tier |
# |---:|---|---:|---:|---:|---:|---|
# | 1 | @alice | 16 | 2 | 6 | 0 | Rising |
# | 2 | @bob | 8 | 1 | 3 | 0 | Rising |
# | 3 | @carol | 7 | 1 | 2 | 0 | Newcomer |
# | 4 | @dave | 6 | 1 | 1 | 0 | Newcomer |
```

Real repos (public repos need no token):

```sh
# Review a pull request (public repos need no token)
maintainer-kit pr-review facebook/react 38547

# Triage open issues (dry run)
maintainer-kit triage mq050831/maintainer-kit

# Apply labels (needs a token with repo scope)
GITHUB_TOKEN=ghp_... maintainer-kit triage mq050831/maintainer-kit --apply

# Release notes for a version
maintainer-kit release-notes mq050831/maintainer-kit --version v0.2.0

# CHANGELOG.md section instead of release-notes Markdown
maintainer-kit release-notes mq050831/maintainer-kit --version v0.2.0 --changelog

# Dependency audit of the current project
maintainer-kit audit

# Stale issues/PRs and contributor ranking
maintainer-kit stale mq050831/maintainer-kit
maintainer-kit contributors mq050831/maintainer-kit --since 2026-01-01

# Repo health scorecard and good first issues
maintainer-kit health mq050831/maintainer-kit
maintainer-kit first-issue facebook/react --limit 5

# Machine-readable output for any command
maintainer-kit pr-review owner/repo 12 --json
```

## Example output

A real run against a public repo (2026-12-08, no token):

```sh
$ maintainer-kit pr-review microsoft/vscode 352415
```

```text
## Maintainer review — PR #352415: sessions: improve inbox priorities hint and responsiveness

- Author: @meganrogge
- Change: 17 files, +838/-258
- Overall risk: **HIGH**
- Verdict: **NEEDS WORK** — high-risk area(s): breaking-change; breaking change without test coverage

### Risk areas
- [medium] **large-diff** — 17 files, +838/-258 lines — consider splitting the change.
- [medium] **test-gap** — No test touched for: src/vs/workbench/browser/parts/views/viewNotification.ts, src/vs/workbench/contrib/sessions/browser/sessionsConfiguration.ts, src/vs/workbench/contrib/sessions/browser/views/sessionsListCommon.ts, src/vs/workbench/contrib/sessions/browser/views/sessionsListRenderers.ts
- [high] **breaking-change** — 3 breaking change(s): src/vs/workbench/browser/parts/views/viewNotification.ts: added export "ViewNotificationActionKind"; src/vs/workbench/browser/parts/views/viewNotification.ts: added export "ViewNotification"; src/vs/workbench/contrib/sessions/browser/views/sessionsListRenderers.ts: added export "SessionNotificationRenderer"

### Breaking changes
- **api** — src/vs/workbench/browser/parts/views/viewNotification.ts: added export "ViewNotificationActionKind"
- **api** — src/vs/workbench/browser/parts/views/viewNotification.ts: added export "ViewNotification"
- **api** — src/vs/workbench/contrib/sessions/browser/views/sessionsListRenderers.ts: added export "SessionNotificationRenderer"

### Missing tests
- `src/vs/workbench/browser/parts/views/viewNotification.ts` has no matching test touched
- `src/vs/workbench/contrib/sessions/browser/sessionsConfiguration.ts` has no matching test touched
- `src/vs/workbench/contrib/sessions/browser/views/sessionsListCommon.ts` has no matching test touched
- `src/vs/workbench/contrib/sessions/browser/views/sessionsListRenderers.ts` has no matching test touched

### Suggested reviewers
@lszomoru, @chryw, @gcgarriga, @houghj16, @mrleemurray

> Generated by maintainer-kit.
```

And a health scorecard for this repo itself (2026-12-08):

```sh
$ maintainer-kit health mq050831/maintainer-kit
```

```text
# Repo health — mq050831/maintainer-kit

**Overall score: 46/100**

| Area | Score | Notes |
| --- | ---: | --- |
| documentation | 22/25 | README present (+10). License present (MIT) (+8). CONTRIBUTING guide present (+4). No code of conduct (+0). |
| automation | 8/25 | 1 CI workflow found (maintainer.yml) (+8). No issue templates (+0). No pull request template (+0). |
| responsiveness | 15/25 | Median first-response time unknown — no sampled issue had a comment (+5 of 15). Nothing open, so nothing is stale (+10). |
| community | 1/25 | No issues or PRs on record — closure rate unknown (+0). Top contributor wrote 100% of commits — bus factor risk (+1). |

> ⚠️ **Bus factor risk:** the top contributor wrote 100% of counted commits.

## Raw signals

- Issues: 0 open / 0 closed (0 stale)
- PRs: 0 open / 0 closed (0 stale)
- Median first response: unknown
- CI workflows: maintainer.yml
- Contributors counted: 1 (30 commits)

> Generated by maintainer-kit.
```

## How the rules work

- **PR risk** is rule-based and transparent: security-sensitive paths
  (`auth`, `token`, `crypto`, and others), migrations, lockfiles, CI workflows,
  diff size, missing tests, and missing PR descriptions are each flagged
  with a level (`low`/`medium`/`high`). No heuristics are hidden.
- **Triage** matches keywords in order of severity: security first,
  then data loss/crash, then bug, performance, feature, docs, question.
  Anything unmatched gets `triage-needed` at P2 for a human to look at,
  unless a custom label rule matches, then the custom label(s) replace
  `triage-needed` (still P2).
  Custom label rules from `.maintainerkit.json` (`label` to `keywords`) are
  added on top and never change the priority.
- **Suggested reviewers** come from the last five committers on each
  touched file (up to five files), excluding the PR author.
- **Release notes** group by PR label (`enhancement`/`feature`,
  `bug`/`fix`, `documentation`/`docs`); unlabelled PRs go under Other.
  Breaking changes are detected from the `breaking-change` label, a
  conventional-commit `!` marker (`feat!: …`, `fix!: …`, and the like),
  or a `BREAKING CHANGE` note, and stay in their
  normal group too.
- **Audit** parses `npm audit --json` (including each advisory's title,
  URL, affected range, and `fixAvailable`) and `npm outdated --json`,
  plus a license scan of `node_modules`. The CLI itself makes no network
  calls, but `npm audit` and `npm outdated` query the npm registry for
  their data. Only the license scan is fully local. If `npm audit`
  cannot reach the registry, the report warns that the vulnerability
  counts are incomplete rather than reporting zero, so a clean-looking
  audit on a dead network is never mistaken for a clean bill of health.

## Use it in CI

`.github/workflows/maintainer.yml` runs `pr-review` on every pull request
and posts the summary as a comment, triages newly opened issues, and runs
a weekly dependency audit, stale report, and contributors report. Copy
that file into any repo to get the same workflow.

## Dogfooding

maintainer-kit runs on itself: its own CI (`.github/workflows/maintainer.yml`)
reviews every pull request with `pr-review` and posts the summary as a
comment, triages newly opened issues with `triage --apply`, and runs a
weekly dependency audit, stale report, and contributors report every
Monday. If a command breaks, this repo feels it first.

## Tests

519 tests, `node:test`, no network.

```sh
npm test   # 519 tests, node:test, no network
```

## Roadmap

What shipped and what's planned lives in
[docs/roadmap.md](docs/roadmap.md). The short version: everything
through v0.3.0 is done (dashboard, demo mode, review queue, milestones,
label sync, achievements, leaderboard, weekly digests, releases,
trends, compare, deps, insights, stale close). Next
up: suggested-reviewer scoring by lines touched, first-response
comments from `triage --apply`, and support for GitLab-hosted projects.

## License

MIT. See [LICENSE](LICENSE).
