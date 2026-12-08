# maintainer-kit

[![CI](https://img.shields.io/github/actions/workflow/status/mq050831/maintainer-kit/maintainer.yml?branch=main)](https://github.com/mq050831/maintainer-kit/actions/workflows/maintainer.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node-%3E%3D%2022-brightgreen.svg)](https://nodejs.org/)

A small, dependency-free CLI that automates the jobs open-source
maintainers repeat every week: reviewing pull requests, triaging issues,
writing release notes, auditing dependencies, spotting stale work, and
thanking contributors.

## Why this exists

Maintaining a popular open-source project is mostly triage, not coding.
Every morning there is a queue: new PRs to review, issues to label and
prioritize, a release to write up, dependencies to audit, stale threads
to close, and contributors to recognize. Each job is small; together
they eat the day — and the longer they wait, the more the project feels
abandoned to its users.

maintainer-kit turns that queue into a few commands. It is deliberately
boring: rule-based, transparent, and read-only by default. Every
decision it makes can be explained in one line ("this PR touches an
auth path", "this issue mentions data loss, so it's P0"), and nothing
is written back to GitHub unless you ask with `--apply`. It is the
kind of tool a maintainer runs before coffee, trusts because it shows
its work, and hands to a new co-maintainer on day one.

It was built for maintainers who review PRs, triage issues, and ship
releases on widely used projects — the same workflow OpenAI's
[Codex for Open Source](https://developers.openai.com/community/codex-for-oss)
program is designed to support: giving maintainers leverage so they can
spend their time on the decisions only a human can make, instead of the
bookkeeping around them.

## What it does

| Command | What it does |
| --- | --- |
| `pr-review <owner/repo> <n> [--comment]` | Summarizes a PR diff: files changed, risk areas (security-sensitive files, migrations, lockfiles, large diffs, CI changes), test gaps, breaking changes, a verdict, and suggested reviewers from recent committers on the touched files. `--comment` posts the review as a PR comment (needs a token). |
| `triage <owner/repo> [--apply] [--dry-run] [--close-duplicates]` | Labels and prioritizes open issues from title/body keywords (security → P0, crash/data loss → P0, bug → P1, performance → P1, feature → P2, docs/question → P3), flags near-duplicates, and honors custom label rules from `.maintainerkit.json`. `--dry-run` (default) previews; `--apply` writes the labels back to GitHub. `--close-duplicates` with `--apply` closes issues that duplicate an older one (score ≥ 0.8). |
| `release-notes <owner/repo> [--since <tag>] [--version <vX.Y.Z>] [--changelog] [--write <file>]` | Groups merged PRs since a tag into Features / Bug fixes / Documentation / Other, with a breaking-changes section, a contributors list with first-time callouts, and a compare link. `--changelog` renders a Keep-a-Changelog-style section for `CHANGELOG.md`; `--write <file>` prepends it to the file (never duplicates a version). |
| `audit [--dir <path>]` | Runs `npm audit` and `npm outdated` and summarizes vulnerabilities by severity with CVE-level detail (advisory title, URL, affected range, fix available), fix suggestions, major/minor updates, and a license summary from `node_modules`. Warns instead of reporting zero when the registry is unreachable. |
| `stale <owner/repo> [--days-issue <n>] [--days-pr <n>]` | Lists open issues and PRs gone quiet past the configured thresholds (defaults: 30 days for issues, 14 for PRs), skipping exempt labels. Read-only. |
| `contributors <owner/repo> [--since <date>]` | Ranks contributors from commit history: commit counts and first/last seen dates. |
| `health <owner/repo>` | Repo health scorecard (0–100) across documentation, automation, responsiveness, and community — README/license/CONTRIBUTING, CI workflows, templates, stale counts, bus factor, open/closed ratio, median time to first response. |
| `first-issue <owner/repo> [--limit <n>]` | Ranks open issues by approachability for newcomers: good-first-issue/help-wanted labels, short well-described bodies, few comments; security labels and stale issues rank down. |
| `doctor [--json]` | Verifies the setup: GitHub token (rate-limit call, remaining/limit/reset), config file, Node ≥ 22.18 and npm, cache directory writable. Pass/warn/fail per item with a fix hint. |
| `config init [--force] [--json]` | Scaffolds a commented `.maintainerkit.json` in the current directory from the defaults. Refuses to overwrite an existing file without `--force`. |
| `weekly <owner/repo> [--json]` | One combined digest: the health scorecard, the stale report, and the contributor summary in a single Markdown document. Read-only. |
| `release <owner/repo> [--since <tag>] [--version <vX.Y.Z>] [--dry-run] [--apply]` | Creates a GitHub release from generated release notes (tag and title are the version). Dry run by default; `--apply` creates it (needs a token). |

Read-only by default. Only these write, and only when asked: `triage --apply` (labels), `pr-review --comment` (PR comment), `triage --close-duplicates --apply` (close duplicates), `release --apply` (creates a GitHub release), `release-notes --write <file>` (CHANGELOG). All writes need a token. See [docs/commands.md](docs/commands.md) for the full command
reference and [docs/configuration.md](docs/configuration.md) for the
optional `.maintainerkit.json` config file.

## Install

Requires Node.js 22 or later.

```sh
git clone https://github.com/mq050831/maintainer-kit.git
cd maintainer-kit
npm install
npm run build
npm link   # or run: node dist/cli.js <command>
```

## Usage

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
- Contributors counted: 1 (13 commits)

> Generated by maintainer-kit.
```

## How the rules work

- **PR risk** is rule-based and transparent: security-sensitive paths
  (`auth`, `token`, `crypto`, …), migrations, lockfiles, CI workflows,
  diff size, missing tests, and missing PR descriptions are each flagged
  with a level (`low`/`medium`/`high`). No heuristics are hidden.
- **Triage** matches keywords in order of severity — security first,
  then data loss/crash, then bug, performance, feature, docs, question.
  Anything unmatched gets `triage-needed` at P2 for a human to look at,
  unless a custom label rule matches — then the custom label(s) replace
  `triage-needed` (still P2).
  Custom label rules from `.maintainerkit.json` (`label → keywords`) are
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
  their data — only the license scan is fully local. If `npm audit`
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

```sh
npm test   # 313 tests, node:test, no network
```

## Roadmap

- [x] Changelog file output (`--changelog`) for `release-notes`
- [x] `npm audit` fix suggestions with breaking-change warnings
- [x] Stale issue/PR detection (`stale`)
- [x] Contributor ranking (`contributors`)
- [x] Repo config file (`.maintainerkit.json`)
- [x] Repo health scorecard (`health`)
- [x] Good-first-issue ranking (`first-issue`)
- [x] `release-notes --write` (prepend to CHANGELOG.md, never duplicates)
- [x] `pr-review --comment` and `triage --close-duplicates` (opt-in writes)
- [x] Setup check (`doctor`), config scaffolding (`config init`), weekly digest (`weekly`), GitHub releases (`release`)
- [x] Annotated-tag support for `--since` (tag objects dereferenced)
- [x] First-timer detection via commit history on repos with >500 closed PRs
- [x] `audit` info-severity bucket; risk paths match whole path segments
- [x] Request timeouts and parallel API calls (max 5 in flight)
- [ ] Suggested-reviewer scoring by lines touched, not just recency
- [ ] `triage --apply` also posts a first-response comment per priority
- [ ] Support for GitLab-hosted projects

## License

MIT. See [LICENSE](LICENSE).
