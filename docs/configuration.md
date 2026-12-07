# Configuration

maintainer-kit works with zero configuration, but a repo can tune its
rules with an optional `.maintainerkit.json` file. The CLI searches
upward from the working directory for the file; the first one found wins.
Missing file → built-in defaults. Invalid JSON → a clear error naming
the file.

## Format

```jsonc
{
  // Extra path patterns treated as security-sensitive in pr-review
  // (substring match, case-insensitive). Replaces the default list
  // wholesale when set — include the defaults you still want.
  "riskPaths": ["workflow", "deploy", "billing"],

  // Issue triage: keyword -> extra labels to apply when the keyword
  // appears in an issue title/body. Merged with the built-in rules;
  // custom labels never change the priority.
  "triageLabels": {
    "flaky": ["flaky-test"],
    "a11y": ["accessibility"]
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
  "testDirs": ["test", "tests", "__tests__", "spec"]
}
```

## Defaults

When no config file is found, these apply:

| Field | Default |
| --- | --- |
| `riskPaths` | `auth`, `security`, `token`, `password`, `secret`, `credential`, `crypto`, `session`, `permission`, `oauth` |
| `triageLabels` | `security` → `security`; `bug` → `bug`; `performance` → `performance`; `enhancement` → `enhancement`; `documentation` → `documentation`; `question` → `question` |
| `staleDaysIssue` | `30` |
| `staleDaysPR` | `14` |
| `staleExemptLabels` | `pinned`, `wontfix`, `blocked` |
| `generatedFilePatterns` | `package-lock.json`, `yarn.lock`, `pnpm-lock.yaml`, `Gemfile.lock`, `Cargo.lock`, `go.sum`, `*.min.js`, `*.min.css`, `*.snap`, `dist/`, `build/`, `generated/`, `vendor/`, `__generated__/` |
| `testDirs` | `test`, `tests`, `__tests__`, `spec` |

## Merge rules

- A partial config merges over the defaults: fields you omit keep their
  default value.
- Array fields (`riskPaths`, `staleExemptLabels`,
  `generatedFilePatterns`, `testDirs`) are **replaced wholesale** when
  set — include the defaults you still want.
- `triageLabels` is **shallow-merged**: your keys add to (or override)
  the defaults, key by key.

## Example

This repo ships its own config at the repository root — see
[`.maintainerkit.json`](../.maintainerkit.json). It adds the
`.github/workflows` directory to the risk paths, relaxes the stale
thresholds to 60 days for issues and 30 for PRs, and treats `dist/` as
generated.
