# Configuration

maintainer-kit works with zero configuration, but a repo can tune its
rules with an optional `.maintainerkit.json` file. The CLI searches
upward from the working directory for the file; the first one found wins.
Missing file: built-in defaults apply. Invalid JSON: a clear error naming
the file.

## Format

```jsonc
{
  // Extra path patterns treated as security-sensitive in pr-review
  // (whole path-segment match, case-insensitive: `auth` matches
  // `src/auth/session.ts` but not `author.ts`). Replaces the default list
  // wholesale when set — include the defaults you still want.
  "riskPaths": ["workflow", "deploy", "billing"],

  // Issue triage: label -> keywords that trigger it. When any keyword
  // appears in an issue title/body, the label is added. Keywords match
  // at a word boundary, so `bug` won't match `debug`. Merged with the
  // built-in rules; custom labels never change the priority.
  "triageLabels": {
    "flaky": ["flaky", "intermittent"],
    "a11y": ["accessibility", "a11y"]
  },

  // Stale thresholds, in days without an update.
  "staleDaysIssue": 60,
  "staleDaysPR": 30,

  // Labels that exempt an issue/PR from staleness.
  "staleExemptLabels": ["pinned", "wontfix", "blocked", "roadmap"],

  // Glob-ish patterns for generated files: excluded from pr-review risk
  // scoring. Replaces the default list wholesale when set.
  "generatedFilePatterns": ["dist/", "package-lock.json", "*.min.js"],

  // Directories that hold tests (a test for src/foo.ts lives under one
  // of these). Used to detect missing tests in pr-review.
  "testDirs": ["test", "tests", "__tests__", "spec"],

  // Label definitions kept in sync with the repo by `labels sync`:
  // name -> { color (6 hex digits, no "#"), description? }.
  // Merged with the 12 built-in labels, key by key.
  "labels": {
    "good-first-issue": { "color": "7057ff", "description": "Good for newcomers" }
  }
}
```

## Defaults

When no config file is found, these apply:

| Field | Default | Meaning |
| --- | --- | --- |
| `riskPaths` | `auth`, `security`, `token`, `password`, `secret`, `credential`, `crypto`, `session`, `permission`, `oauth` | Extra path patterns treated as security-sensitive in `pr-review` |
| `triageLabels` | Label to keywords that trigger it: `security`: [`security`]; `bug`: [`bug`]; `performance`: [`performance`]; `enhancement`: [`enhancement`]; `documentation`: [`documentation`]; `question`: [`question`] | Label to keywords that trigger it |
| `staleDaysIssue` | `30` | Days without an update before an issue counts as stale |
| `staleDaysPR` | `14` | Days without an update before a PR counts as stale |
| `staleExemptLabels` | `pinned`, `wontfix`, `blocked` | Labels that exempt an issue/PR from staleness |
| `generatedFilePatterns` | `package-lock.json`, `yarn.lock`, `pnpm-lock.yaml`, `Gemfile.lock`, `Cargo.lock`, `go.sum`, `*.min.js`, `*.min.css`, `*.snap`, `dist/`, `build/`, `generated/`, `vendor/`, `__generated__/` | Patterns for generated files, excluded from `pr-review` risk scoring |
| `testDirs` | `test`, `tests`, `__tests__`, `spec` | Directories that hold tests, used to detect missing tests in `pr-review` |
| `labels` | 12 built-in labels (`bug`, `security`, `enhancement`, `documentation`, `question`, `performance`, `triage-needed`, `good-first-issue`, `priority:P0`–`priority:P3`) with colors and descriptions | Label definitions kept in sync with the repo by `labels sync` |

## Merge rules

- A partial config merges over the defaults: fields you omit keep their
  default value.
- Array fields (`riskPaths`, `staleExemptLabels`,
  `generatedFilePatterns`, `testDirs`) are **replaced wholesale** when
  set. Include the defaults you still want.
- `triageLabels` is **shallow-merged**: your keys add to (or override)
  the defaults, key by key.
- `labels` is **shallow-merged** the same way: your labels add to (or
  override) the 12 built-in labels, key by key.
- Values of the wrong type are rejected with a clear error naming the
  field (e.g. `riskPaths` must be an array of strings,
  `staleDaysIssue` a non-negative number). `null` counts as absent,
  like an omitted key.

## Example

This repo ships its own config at the repository root. See
[`.maintainerkit.json`](../.maintainerkit.json). It adds the
`.github/workflows` directory and `workflow` to the risk paths, relaxes
the stale thresholds to 60 days for issues and 30 for PRs, adds
`roadmap` to the stale-exempt labels, and replaces the generated-file
list with a shorter one (`package-lock.json`, `dist/`, `*.min.js`,
`*.snap`).

## Environment variables

| Variable | Default | Meaning |
| --- | --- | --- |
| `GITHUB_TOKEN` / `GH_TOKEN` | unset | GitHub token for private repos, higher rate limits, and any write (`--apply`, `--comment`). `--token` wins over both. |
| `MAINTAINER_KIT_TIMEOUT_MS` | `30000` | Per-request timeout for GitHub API calls, in milliseconds. A timed-out request fails with a clear error instead of hanging. |
| `MAINTAINER_KIT_CACHE_DIR` | off | Opt-in directory for caching GET responses (1-hour TTL by default); `MAINTAINER_KIT_CACHE_TTL_MS` overrides the TTL. Errors are never cached. |
