# Changelog

All notable changes to maintainer-kit are documented here. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/): each
release lists Added / Changed / Fixed, dated by the day the work landed
on `main`. (No git tags have been published yet. Versions are dated by
commit; see [CONTRIBUTING.md](CONTRIBUTING.md#release-process) for the
tagging step.)

## [v1.2.0] - 2026-12-12

Core v0.5.1 plus AI V2.0: a deterministic four-stage hybrid AI layer
on top of the existing rule engine, exposed through 7 new commands
(36 total), a native MCP server, and a 6-tab AI Studio. No model
calls, no new runtime dependencies (still zero). The test suite grew
from 655 to 745 tests (744 passing, 1 skipped) offline.

### Added

- Stage 1, context compression and secret redaction (`ai-context`):
  generated files dropped, remaining files ranked by risk score,
  patches compacted to changed lines only, secrets redacted in 7
  categories (GitHub tokens, AWS keys, API keys, private keys,
  bearer tokens, passwords, emails), and the packet trimmed to a
  token budget. Token counts are bilingual estimates (latin text at
  about 4 characters per token, CJK at 1.5 tokens per character).
- Stage 2, bilingual TF-IDF semantics (`ai-semantic`): light English
  stemming, CJK unigram plus bigram tokenization, TF-IDF vectors
  with title weighting, duplicate clustering by cosine similarity,
  Discussions-to-issue matching, and keyword intent routing over 16
  routes in English and Chinese.
- Stage 3, shared tool layer (`ai-tools`): 12 maintainer tools
  (`maintainer_health`, `maintainer_hybrid_pr_review`,
  `maintainer_semantic_triage`, `maintainer_release_notes`,
  `maintainer_insights`, `maintainer_review_queue`,
  `maintainer_codeowners`, `maintainer_response_time`,
  `maintainer_release_ready`, `maintainer_discussions`,
  `maintainer_ask`, `maintainer_demo_overview`), each returning
  Markdown plus a structured data payload. The CLI, the MCP server,
  and the AI Studio all run these same implementations. Without a
  repo argument a tool runs offline on the demo fixtures.
- Stage 4, grounding verification (`ai-verify`): findings are
  checked against the files actually changed, the labels that exist,
  and the known owner handles. A finding citing something outside
  those sets is intercepted as ungrounded before it reaches the user.
- `ai-review <owner/repo> <n> [--budget <n>]`: hybrid PR review. The
  rule-based review plus the compressed context packet stats, a
  CODEOWNERS match for the changed files, and grounding verification
  of every finding. `--budget` sets the packet token budget
  (default: adaptive, capped at 1,800).
- `ask "<query>" [owner/repo]`: natural-language assistant. Intent
  routing picks the matching command, prints the routing trace with
  matched phrases and confidence, and runs it. Without a repo it
  answers from the offline demo fixtures.
- `semantic-triage <owner/repo>`: TF-IDF triage of open issues with
  labels, priorities, duplicate clusters with similarity scores, and
  a reply draft per issue that needs one. Read-only; drafts are
  printed, never posted.
- `benchmark [--json]`: offline ablation benchmark on synthetic
  fixtures (token budget 900 per PR). Measured on 2026-12-12 by
  running the real algorithms: context compression saved a mean of
  85.1% (5,276 raw tokens to 691) against 48.1% for a lockfile-only
  baseline (5,276 to 2,468); duplicate retrieval TF-IDF F1 1.000
  against title Jaccard F1 0.000 (10 docs, 4 gold pairs); secret
  redaction recall 7/7; grounding interception 8/8; intent routing
  accuracy 12/12; release gate verdicts matched 6/6.
- `mcp`: native MCP server, JSON-RPC 2.0 over stdio, protocol
  2024-11-05, hand-rolled with no MCP SDK. Exposes the 12 shared
  tools to MCP clients such as Cursor and Claude Desktop.
- `studio [--port <n>]`: AI Studio, a local 6-tab web console (PR
  Review, Semantic Triage, Assistant, Dashboard, MCP Tools,
  Benchmark) on the loopback interface, default port 4173. One
  self-contained page, offline on the demo fixtures, no external
  requests. The MCP Tools tab tests tools through the real MCP
  handler.
- `ci init [--force]`: scaffolds `.github/workflows/maintainer-kit.yml`,
  a weekly read-only workflow running `health` and `release-ready`
  with read-only permissions. Refuses to overwrite without
  `--force`.
- Demo mode gained 8 subcommands: `release-ready`, `ask`,
  `ai-review`, `semantic-triage`, `codeowners`, `response-time`,
  `review-queue`, and `insights` (22 demo subcommands total).

### Changed

- Command count 29 to 36 (7 new: `ai-review`, `ask`, `benchmark`,
  `ci`, `mcp`, `semantic-triage`, `studio`).
- Version 0.5.1 to 1.2.0, marking the AI layer as the 1.x line on
  top of the v0.5.1 core.

### Notes on the benchmark numbers

- Every benchmark number above is measured by running the real
  algorithms on deterministic synthetic fixtures. They are fixture
  measurements, not field results on real repositories, and the
  token counts are estimates from the bilingual estimator, not a
  specific model tokenizer.
- The measured mean compression (85.1%) differs from
  pre-implementation estimates. Only measured numbers are reported
  in the docs and the benchmark output.
- The lockfile-only baseline honestly wins one of the four
  compression scenarios (a dependency PR, 92.9% against 91.5%),
  because the hybrid packet keeps the structured dependency summary
  instead of dropping everything. The benchmark prints that note
  next to the row.

## [v0.5.1] - 2026-12-11

Fixes only: all 16 findings from an adversarial review of the v0.5.0
code, each with a regression test. No new commands; the test suite
grew from 631 to 655 tests passing offline.

### Fixed

- `response-time`: a PR answered only by a review is now counted as
  answered. The fetcher reads `/pulls/{n}/reviews` for sampled PRs
  (draft PENDING reviews are skipped: the author cannot see them) and
  takes the earliest valid reply across comments and reviews.
- `response-time`: an early comment with an invalid date (clock skew)
  no longer hides a later valid response. Candidates are collected
  and the earliest valid one wins instead of breaking after the first
  non-author comment.
- `response-time`: an unparseable `createdAt` reports an unknown age
  instead of `NaNh` in Markdown and null in JSON with no explanation.
  Pipes in titles and labels are escaped so table rows stay intact,
  and the report now says only the first 10 comments (and first 10
  reviews for PRs) are read per item.
- `response-time` and `codeowners` gatherers now validate `limit` and
  `windowDays` like `fetchTrends` validates `weeks`: a non-positive
  value throws instead of silently sampling nothing.
- `codeowners`: email owners (`*.go docs@example.com`) are kept
  instead of dropping the whole rule as uncovered.
- `codeowners`: a file whose contents are not valid base64 is now
  treated as absent with a warning. `Buffer.from` never throws on
  invalid base64, so the old error path was dead code; the content
  is validated against the base64 alphabet first.
- `codeowners`: a directory-only pattern (`docs/`) no longer matches
  a file of the same name, only files under the directory. Backslash
  escapes now work (`\*` matches a literal `*`), and `[!a]` negates
  like gitignore instead of matching `a` and not `b`.
- `release-ready`: a branch protected by a GitHub ruleset is no
  longer reported as unprotected. The protection endpoint 404s for
  ruleset protection too, so a 404 now falls back to the branch
  response's own `protected` flag, which covers both mechanisms.
- `release-ready`: `non-blocker`, `unblocker`, and `not-blocker`
  labels no longer count as release blockers.
- `release-ready`: `CHANGELOG.txt`, `CHANGELOG.rst`, and
  `CHANGELOG.adoc` at the repo root now count as changelogs.
- `trends`: an item exactly on a week boundary now lands in the week
  starting then instead of the week ending then (ceil, not floor).
- `compare`: exact open totals are kept when only a closed-bucket
  search fails. Open/closed exactness is now tracked per bucket in
  `HealthInputs` (`openIssuesApproximate`, `openPRsApproximate`)
  instead of discarding every exact total once any bucket failed.
- `release-notes`: "No breaking changes", "this is not a breaking
  change", and "non-breaking" no longer flag a PR as breaking, unless
  the same text also carries an explicit `BREAKING CHANGE:` marker.
- `release-notes`: first-timer detection now compares the committer
  date (when the change landed), falling back to the author date, so
  a commit authored before the tag but merged after it no longer
  wrongly marks its author as a previous contributor.
- Markdown tables in `discussions`, `first-issue`, and `review-queue`
  escape pipes in titles and categories too (same bug class as the
  `response-time` and `codeowners` tables).

### Checked and not a bug

- `release-ready` encodes `/` as `%2F` in branch and tag paths via
  `encodeURIComponent`. Verified live against api.github.com: a
  slashed branch (`01-19-Move_next/react-dev-overlay_into_next` in
  vercel/next.js) returns 200 when requested encoded, so the
  encoding is fine and nothing was changed.

## [v0.5.0] - 2026-12-11

The release that adds Discussions triage and fixes 11 correctness
bugs found by adversarial review: 29 commands, and a test suite grown
from 590 to 631 tests passing offline.

### Added

- Discussions triage (`discussions`): unanswered and stale GitHub
  Discussions, newest first. Discussions are GraphQL-only, so this
  uses a hand-rolled `GitHub.graphql` call over built-in fetch: one
  POST, no new dependency, and the zero-dependency rule stays intact.
  GraphQL always needs a token, so the command fails fast without one.
  Repos with Discussions disabled report that instead of an empty list.
  `demo discussions` runs the same classification on fixture data.
- `pr-review` ranks suggested reviewers by files touched: the CLI
  counts how many of the PR's sampled files each recent committer
  touched, and the review shows the count (`@alice (3 files)`). Lines
  touched is not cheaply available from the API, so files touched is
  the honest approximation, documented as such.

### Changed

- Demo mode now previews `stale --close` and `triage --close-duplicates`
  as dry runs instead of silently ignoring the flags, and refuses
  `pr-review --comment` and `release-notes --write` with the same
  read-only error as `--apply`. A near-duplicate fixture pair
  (issues #45/#50) makes the triage preview demonstrable.
- `health` halves the "0 stale" credit (from +10 to +5) when the open
  issues/PRs list hit the 200-item fetch cap, so a clean sample of the
  newest 200 items no longer earns full credit for an unscanned
  backlog. The report names the capped sample.

### Fixed

- Write helpers now send the resolved token: `createRelease`,
  `closeDuplicate`, and `closeStaleItem` checked an explicit or
  env-only token but then called `gh.post` / `gh.patch`, which only
  sent the instance token, so the write went out unauthenticated and
  failed 401. `GitHub.post` and `GitHub.patch` accept a per-call token
  override, and the helpers pass the resolved token.
- `triage --close-duplicates` now records the closure as a duplicate:
  the close PATCH sends `state_reason: 'duplicate'` instead of
  closing as "completed".
- `release-notes --write`: an unbracketed prerelease heading
  (`## 1.0.0-beta`) no longer blocks the release version `1.0.0`.
- `audit`: parenthesised SPDX expressions (`(GPL-3.0 OR MIT)`,
  `(GPL-3.0)`) are now flagged non-permissive, and `npm outdated`
  entries with a missing current or latest version are skipped
  instead of counted as major or minor updates.
- `achievements`: the streak now counts UTC days, not the date as
  written in the timestamp, so offset timestamps no longer earn a
  streak for days with no UTC commit.
- `first-issue`: an unparseable `created_at` is scored as unknown and
  says so, instead of silently scoring as fresh.
- `leaderboard`: a `--since` window now excludes review points (review
  counts carry no dates, so they cannot be windowed) instead of
  putting all-time reviewers on a windowed board.
- `review-queue`: a dismissed approval no longer scores as "ready to
  merge" (-20); it needs a fresh review (+8), and a later re-approval
  counts again.
- `milestone`: overdue by less than a day now renders "Overdue by less
  than a day" instead of "Overdue by 1 day"; overdue days count whole
  days elapsed.
- `doctor`: a throwing `npmVersion` or `config` check is now a `fail`
  entry in the report, not an exception (the function's own doc says
  it never throws for a failed check).

## [v0.4.0] - 2026-12-09

The release that adds three maintainer capabilities and fixes 11
correctness bugs found by adversarial review: 28 commands, and a test
suite grown from 523 to 590 tests passing offline.

### Added

- First-response SLA tracking (`response-time`): median and p90 time
  from opened to first non-author reply, share within the SLA target
  (default 24h), per-label breakdown, and the still-waiting list,
  oldest first.
- CODEOWNERS coverage of open PRs (`codeowners`): which changed files
  lack an owner, per-PR uncovered files, and a per-owner table of
  changed files owned. Reads `.github/CODEOWNERS`, `CODEOWNERS`, or
  `docs/CODEOWNERS` in GitHub's order.
- Release readiness checklist (`release-ready`): CI status on the
  default branch head, branch protection, CHANGELOG presence, open
  blockers, and whether the version tag is still free. Unmeasurable
  checks report `warn` or `unknown` instead of passing silently.

### Fixed

- `audit`: no longer prints a Clean line when the registry was
  unreachable and the counts are incomplete. The dashboard audit card
  now shows the same warnings and also suppresses its Clean line.
- `triage --apply`: re-triaging no longer stacks old `priority:`
  labels; the old priority label is replaced.
- `dashboard`: a merged PR from a deleted (null-user) account no
  longer crashes rendering; it shows as `ghost`. Quick actions no
  longer list `compare` and `deps` commands that cannot run as
  printed.
- `deps`: a dependency installed newer than the registry latest is
  now `up-to-date`, not outdated.
- `changelog-write`: a prerelease heading such as `## [v0.2.0-beta]`
  no longer blocks writing the `v0.2.0` section.
- `motivate --seed`: a non-numeric value now fails with a clear
  error instead of silently using seed 0.
- `pr-comment`: comment POSTs now use the GitHub instance's base URL
  instead of a hardcoded `api.github.com`.
- `compare`: stale counts now honor the configured exempt labels,
  matching `stale`.
- `health`: the first-response sample now orders mixed-precision ISO
  timestamps as instants, not strings.

### Changed

- GitHub API errors are clearer: a non-JSON 200 response and an
  unreachable host now name the path and the likely cause instead of
  leaking a bare `SyntaxError` or `fetch failed`. Cache keys now
  include the API base URL, so two instances cannot share entries.
- `health` fetches first-response comments with 5 in flight instead
  of one at a time (about 11 to 13 percent faster on huge repos), and
  a search rate-limit error now surfaces instead of silently
  degrading the counts.
- CLI output: all standalone reports use `#` headings; `doctor`
  reports `[PASS]`, `[WARN]`, `[FAIL]` instead of emoji; counts use
  thousands separators; singular and plural forms are correct; each
  report ends with exactly one footer. Triage prints one `- Changes:`
  line per issue and one mode line per run.

## [v0.3.0] - 2026-12-08

The release that redrew the brand and added five maintainer capabilities:
25 commands, an interactive Trends chart in the dashboard, and a test
suite grown from 453 to 523 tests passing offline.

### Added

- Natural watercolor brand: a new single-line squirrel logo and a
  watercolor hero banner replace the geometric mark and the Liquid Glass
  banner; the features strip and the dashboard header logo were remade
  to match. A new Trends icon (`docs/assets/icons/trends.png`).
- Activity trends (`trends`): commits, PRs opened, and issues opened
  per week over the last N weeks (default 8), with ASCII bar charts and
  a note when the API caps make counts lower bounds. The dashboard
  gains a Trends section with a grouped canvas bar chart (same data).
- Repo comparison (`compare`): a side-by-side health table for two
  repos (health score and areas, open issues/PRs, stale counts, top
  contributors, median first response, license, CI workflows).
- Dependency freshness (`deps`): outdated direct dependencies with
  current / wanted / latest versions and a 0–100 freshness score.
  Warns instead of reporting clean when the npm registry is
  unreachable, same as `audit`.
- Maintainer insights (`insights`): bus factor, contributor
  concentration (top contributor and top-3 share), single-maintainer
  risk warning, first-time vs returning contributor ratio.
- Stale cleanup (`stale --close`): dry run by default, listing exactly
  what would close; `--apply` posts a short comment and closes the
  items (needs a token; `--dry-run` always wins over `--apply`).

### Fixed

- `compare`: when the GitHub search API is unavailable, open
  issue/PR counts now come from the same capped lists as the stale
  counts, so the table can no longer show fewer open items than stale
  ones.

## [v0.2.0] - 2026-12-08

The release that turned a four-command tool into a full maintainer
workbench: 20 commands, an offline demo mode, a static HTML dashboard,
contributor recognition, and a visual identity. Test suite grew from
78 to 453 tests passing offline.

### Added

- Static HTML dashboard (`dashboard`): health gauge, contributor bar
  chart, stale items, recent merged PRs, activity timeline, top
  reviewers, label distribution, achievements preview, quick actions,
  optional local dependency audit (`--audit`). Self-contained (inline
  CSS/JS, no external requests), interactive (light/dark theme toggle,
  view tabs, stale filters, contributor sorting, per-card collapse,
  Export JSON, Print, Copy summary), PNG icons only, no SVG.
- Offline demo mode (`demo`): every read-only command runs on built-in
  fixture data with no network and no token. `demo` with no subcommand
  lists the 13 demoable commands.
- Review queue (`review-queue`): open PRs ranked by review urgency
  (age, wait time, diff size, review state, check status); ranks the
  `--limit` oldest-waiting PRs (default 30).
- Milestone progress (`milestone`): percent complete, open/closed
  counts, due status (`overdue` / `due-soon` / `on-track` /
  `no-due-date`); `--milestone <title>` filters to one milestone.
- Label sync (`labels [sync]`): syncs the `labels` section of
  `.maintainerkit.json` to the repo (create missing, update mismatched);
  dry run by default, `--apply` writes.
- Contributor recognition: achievements (`achievements`: First PR,
  Ten PRs, Reviewer, Bug Hunter, Docs Hero, Streak Keeper, Night Owl,
  Weekend Warrior, Comeback Kid), leaderboard (`leaderboard`: points =
  commits × 1 + merged PRs × 5 + reviews × 2; tiers Core / Regular /
  Rising / Newcomer; `--season <days>`), `motivate` (random
  encouragement line, `--seed <n>` for a reproducible one).
- `--version` now prints the version plus a rotating daily maintainer
  tip.
- Setup check (`doctor`): token (rate-limit call, remaining/limit/
  reset), config file, Node ≥ 22.18 and npm, cache directory writable;
  pass/warn/fail per item with a fix hint. `--json` supported.
- Config scaffolding (`config init`): writes a commented
  `.maintainerkit.json`; refuses to overwrite without `--force`.
- Weekly digest (`weekly`): health scorecard + stale report +
  contributor summary in one Markdown document (or one JSON object).
- GitHub releases (`release`): creates a release from generated notes;
  dry run by default, `--apply` creates it (needs a token).
- Stale tracking (`stale`): open issues/PRs quiet past the configured
  thresholds (defaults 30 / 14 days), exempt labels skipped.
- Contributor ranking (`contributors`): commit counts and activity
  date ranges, `--since <date>` window.
- Repo health scorecard (`health`): 0–100 across documentation,
  automation, responsiveness, community, with raw signals printed.
- Good-first-issue ranking (`first-issue`): approachability scoring
  with a per-issue explanation.
- `release-notes --changelog` (Keep-a-Changelog section output) and
  `release-notes --write <file>` (prepend to CHANGELOG.md, never
  duplicates a version).
- `pr-review --comment` (post the review as a PR comment) and
  `triage --close-duplicates` (close issues duplicating an older one,
  similarity ≥ 0.8, with a linking comment).
- `.maintainerkit.json` config file: risk paths, triage label rules,
  stale thresholds and exempt labels, generated-file patterns.
- PNG brand assets: hand-drawn squirrel logo, hero banner, 12 feature
  icons, light/dark dashboard screenshots.
- `docs/roadmap.md`, `docs/examples.md`, `docs/troubleshooting.md`,
  and this CHANGELOG.

### Changed

- `pr-review` now detects breaking changes (export additions,
  `breaking-change` label, conventional-commit `!`, `BREAKING CHANGE`
  notes), gives a verdict, and flags test gaps per file.
- `triage` keywords match at a word boundary (`bug` no longer matches
  `debug`); custom label rules replace `triage-needed` instead of
  adding to it; `--dry-run` wins over `--apply`.
- `audit` gained CVE-level detail (advisory title, URL, affected range,
  fix availability), fix suggestions with major-bump warnings, an
  info-severity bucket, and a license summary from `node_modules`.
- `release-notes` first-timer detection now also consults commit
  history, so it works on repos with more than 500 closed PRs.
- `release-notes --since` dereferences annotated tags (tag objects),
  so `--since <annotated-tag>` covers the right range.
- Risk-path matching is now whole-path-segment based (`auth` no longer
  matches `author.ts`).
- API client: 30 s per-request timeout (override with
  `MAINTAINER_KIT_TIMEOUT_MS`), parallel fetches (max 5 in flight),
  opt-in response cache (`MAINTAINER_KIT_CACHE_DIR`, 1 h TTL, keyed
  per token).
- `health` falls back to the capped list fetch when the search API
  refuses a repo (422) and says so in the report instead of
  pretending the counts are exact.
- README restructured: hero with logo and banner, feature showcase,
  dashboard preview with screenshots, comparison table, FAQ, command
  table (all 20 commands), "What's new" section.

### Fixed

- `review-queue` no longer produces NaN scores for PRs without
  review data.
- A runaway fetch in `review-queue` (up to ~2,000 calls on repos with
  many open PRs) is capped by the `--limit` oldest-waiting window.
- `--dry-run` is now honored by every command that accepts it
  (previously `triage --apply --dry-run` could still write).
- `audit` warns instead of reporting zero when the npm registry is
  unreachable.
- Merged PRs no longer show `+undefined/-undefined` in the dashboard.
- A token-shaped string pasted as a repo slug is redacted from error
  output instead of being echoed back.
- Large-repo pagination: issue/PR list fetches cap at 10 pages /
  1,000 items (GitHub returns 422 past page 10 on large datasets).

## [v0.1.0] - 2026-12-07

Initial release: the four core commands, dependency-free, read-only
by default.

### Added

- `pr-review <owner/repo> <n>`: PR diff summary: files changed, risk
  areas (security-sensitive paths, migrations, lockfiles, CI changes,
  diff size), test gaps, suggested reviewers from recent committers.
- `triage <owner/repo>`: keyword-based issue labelling and priority
  (security: P0, crash/data loss: P0, bug: P1, performance: P1,
  feature: P2, docs/question: P3), near-duplicate flagging,
  `--dry-run` by default, `--apply` writes labels back.
- `release-notes <owner/repo>`: merged PRs grouped into Features /
  Bug fixes / Documentation / Other, with breaking changes,
  contributors with first-time callouts, and a compare link.
- `audit [--dir <path>]`: `npm audit` + `npm outdated` summary with
  vulnerability counts by severity and a license scan of
  `node_modules`.
- 78 offline tests (`node:test`, no network).
