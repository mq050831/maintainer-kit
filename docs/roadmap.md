# Roadmap

Where maintainer-kit is headed. Checked items shipped; unchecked items
are planned, in no promised order. See [CHANGELOG.md](../CHANGELOG.md)
for what each released version actually contains.

## Shipped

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
- [x] Static HTML dashboard (`dashboard`), review queue (`review-queue`), milestone progress (`milestone`), label sync (`labels`)
- [x] Offline demo mode (`demo`), achievements (`achievements`), leaderboard (`leaderboard`), `motivate` and daily tips in `--version`
- [x] Visual identity: logo, hero banner, PNG icon set, and a redesigned dashboard (light + dark themes)
- [x] Documentation: command reference, configuration guide, design guide, real-world examples, troubleshooting, changelog
- [x] Natural watercolor brand: line-art squirrel logo, watercolor hero banner, remade features strip, new dashboard header logo
- [x] Activity trends (`trends`) with a Trends chart in the dashboard; repo comparison (`compare`); dependency freshness (`deps`); maintainer insights (`insights`); stale cleanup (`stale --close`)
- [x] First-response SLA tracking (`response-time`); CODEOWNERS coverage of open PRs (`codeowners`); release readiness checklist (`release-ready`)
- [x] Discussions triage (`discussions`) via hand-rolled GraphQL (no new dependency)
- [x] Suggested-reviewer scoring by files touched (lines touched is not cheaply available from the API, so files touched is the honest approximation)

## Planned

- [ ] `triage --apply` also posts a first-response comment per priority
- [ ] Support for GitLab-hosted projects

## Deliberately not planned

- No hosted service, no accounts, no telemetry. The tool is a local
  CLI and stays one.
- No AI review or generated text: every decision is rule-based and
  printed in the output so it can be checked.
- No writes without an explicit flag. Read-only by default is a
  design rule, not a default setting.
