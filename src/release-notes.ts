// Release notes from merged PRs since a tag (or all recent merged PRs).
// Grouped by label so a maintainer can paste them into a GitHub release.

import type { GhPull } from './github.js';

export interface ReleaseNotes {
  version: string;
  features: string[];
  fixes: string[];
  docs: string[];
  other: string[];
}

function entry(pr: GhPull): string {
  return `- ${pr.title} (#${pr.number}) by @${pr.user.login}`;
}

export function groupPulls(version: string, pulls: GhPull[]): ReleaseNotes {
  const notes: ReleaseNotes = { version, features: [], fixes: [], docs: [], other: [] };
  for (const pr of pulls) {
    const labels = pr.labels.map((l) => l.name.toLowerCase());
    if (labels.includes('enhancement') || labels.includes('feature')) notes.features.push(entry(pr));
    else if (labels.includes('bug') || labels.includes('fix')) notes.fixes.push(entry(pr));
    else if (labels.includes('documentation') || labels.includes('docs')) notes.docs.push(entry(pr));
    else notes.other.push(entry(pr));
  }
  return notes;
}

export function notesToMarkdown(notes: ReleaseNotes): string {
  const lines = [`## ${notes.version}`, ``];
  const section = (title: string, items: string[]) => {
    if (items.length === 0) return;
    lines.push(`### ${title}`, ...items, ``);
  };
  section('Features', notes.features);
  section('Bug fixes', notes.fixes);
  section('Documentation', notes.docs);
  section('Other changes', notes.other);
  if (lines.length === 2) lines.push('_No merged pull requests in this range._', ``);
  return lines.join('\n');
}
