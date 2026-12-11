// Prepend a generated CHANGELOG section to a Keep-a-Changelog-style file.
// Pure string operation: no filesystem access, so the caller (the CLI)
// owns reading/writing the file.
//
// `section` is the body of the new entry (bullet list, etc.); the version
// heading `## [version] - YYYY-MM-DD` is generated from `version` and
// today's date. Running twice with the same version never duplicates the
// entry: the second call is refused with `changed: false`.

export interface ChangelogWriteResult {
  /** Full file contents after the operation (unchanged when refused). */
  content: string;
  /** False when the version section already existed. */
  changed: boolean;
  reason: string;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * True when `content` already has a `## [version]` / `## version` heading
 * (with or without brackets, with or without a trailing date).
 */
export function hasChangelogVersion(content: string, version: string): boolean {
  // After the version must come ']', whitespace, '-', or end of line —
  // a plain \b would let "1.0" match "## [1.0.0]". The brackets must
  // also match as a pair, so a prerelease heading "## [v0.2.0-beta]"
  // does not count as version "v0.2.0". The bare form may not be
  // followed by '-' either: "## 1.0.0-beta" is a prerelease heading, not
  // version "1.0.0" (the bare alternative used to accept the '-' and
  // block the release).
  const v = escapeRegExp(version);
  const re = new RegExp(`^##\\s+(?:\\[${v}\\](?:\\s|-|$)|${v}(?:\\s|$))`, 'm');
  return re.test(content);
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

export function prependChangelog(
  existing: string | null,
  section: string,
  version: string,
): ChangelogWriteResult {
  const body = section.trim();
  const heading = `## [${version}] - ${todayIso()}`;
  const block = `${heading}\n\n${body}`;

  if (existing === null || existing.trim() === '') {
    return {
      content: `# Changelog\n\n${block}\n`,
      changed: true,
      reason: `Created new CHANGELOG with version ${version}.`,
    };
  }

  if (hasChangelogVersion(existing, version)) {
    return {
      content: existing,
      changed: false,
      reason: `Version ${version} already present in CHANGELOG. Refusing to duplicate.`,
    };
  }

  // Insert the new section right after the file's H1 header (usually
  // "# Changelog"), keeping any existing preamble in place. If there is
  // no H1, the section goes at the very top.
  const lines = existing.split('\n');
  let insertAt = 0;
  if (lines[0]?.startsWith('# ')) {
    insertAt = 1;
    while (insertAt < lines.length && lines[insertAt] === '') insertAt += 1;
  }
  const before = lines.slice(0, insertAt).join('\n');
  const after = lines.slice(insertAt).join('\n');
  const content = `${before ? `${before}\n\n` : ''}${block}\n\n${after}`
    .replace(/\n{3,}/g, '\n\n')
    .replace(/\n+$/, '\n');
  return {
    content,
    changed: true,
    reason: `Prepended version ${version} to CHANGELOG.`,
  };
}
