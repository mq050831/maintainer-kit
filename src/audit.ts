// Dependency audit: parse `npm audit --json` and `npm outdated --json`
// into a short summary a maintainer can act on, with CVE-level detail
// (advisory title, URL, affected range, fix available), fix suggestions,
// and a local license summary from node_modules. Pure parsing + a thin
// runner over child_process so the parsing is testable offline.
// Everything here is offline-safe: data comes only from local npm
// commands and local files, never from the network.

import { execFile } from 'node:child_process';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

export interface AuditVulnDetail {
  name: string;
  severity: string;
  title: string;
  /** Advisory URL, e.g. https://github.com/advisories/GHSA-xxxx. Empty when unknown. */
  url: string;
  /** Affected version range, e.g. "<4.17.21". Empty when unknown. */
  range: string;
  /** What npm says can fix it, or false when no fix is available. */
  fixAvailable: { name: string; version: string; isSemVerMajor: boolean } | false;
  /** Human-readable fix suggestion, present when fixAvailable is an object. */
  fixSuggestion?: string;
}

export interface AuditSummary {
  total: number;
  critical: number;
  high: number;
  moderate: number;
  low: number;
  top: { name: string; severity: string; title: string }[];
  /** Full CVE-level detail for every vulnerability, worst severity first. */
  details: AuditVulnDetail[];
}

export interface OutdatedSummary {
  count: number;
  major: { name: string; current: string; wanted: string; latest: string }[];
  minor: { name: string; current: string; wanted: string; latest: string }[];
}

/** Licenses found in node_modules, counted by SPDX id. `available` is
 *  false when node_modules is absent — run `npm install` first. */
export interface LicenseSummary {
  available: boolean;
  total: number;
  counts: Record<string, number>;
  /** Packages whose license is non-permissive (GPL/AGPL/LGPL/SSPL …). */
  nonPermissive: string[];
}

const NON_PERMISSIVE = /^(GPL|AGPL|LGPL|SSPL|CC-BY-NC|BUSL|OSL|EPL)/i;

function fixSuggestionFor(fix: { name: string; version: string; isSemVerMajor: boolean }): string {
  const bump = `update ${fix.name} to >=${fix.version}`;
  return fix.isSemVerMajor
    ? `${bump} (major version bump — check for breaking changes first)`
    : bump;
}

type RawVuln = {
  severity?: string;
  title?: string;
  range?: string;
  fixAvailable?: false | { name: string; version: string; isSemVerMajor: boolean };
  via?: (string | { name?: string; title?: string; url?: string; range?: string; severity?: string })[];
};

function detailFrom(name: string, v: RawVuln): AuditVulnDetail {
  // `via` is an array of advisory objects, or (for transitive
  // vulnerabilities) plain package-name strings.
  const via = v.via ?? [];
  const advisory = via.find((x): x is { title?: string; url?: string; range?: string; severity?: string } => typeof x === 'object');
  const viaNames = via.filter((x): x is string => typeof x === 'string');
  const title = advisory?.title ?? v.title ?? (viaNames.length > 0
    ? `Transitive vulnerability via ${viaNames.join(', ')}`
    : 'Vulnerability');
  const detail: AuditVulnDetail = {
    name,
    severity: v.severity ?? advisory?.severity ?? 'low',
    title,
    url: advisory?.url ?? '',
    range: advisory?.range ?? v.range ?? '',
    fixAvailable: v.fixAvailable ?? false,
  };
  if (typeof detail.fixAvailable === 'object') {
    detail.fixSuggestion = fixSuggestionFor(detail.fixAvailable);
  }
  return detail;
}

export function parseAudit(json: unknown): AuditSummary {
  const root = (json ?? {}) as {
    vulnerabilities?: Record<string, RawVuln>;
    // npm audit v6-era format: advisories keyed by id.
    advisories?: Record<string, { module_name: string; severity: string; title: string; url: string; vulnerable_versions: string; patched_versions?: string }>;
  };
  const summary: AuditSummary = { total: 0, critical: 0, high: 0, moderate: 0, low: 0, top: [], details: [] };
  const severityRank: Record<string, number> = { critical: 0, high: 1, moderate: 2, low: 3 };
  const list: AuditVulnDetail[] = [];
  for (const [name, v] of Object.entries(root.vulnerabilities ?? {})) {
    list.push(detailFrom(name, v));
  }
  for (const adv of Object.values(root.advisories ?? {})) {
    list.push({
      name: adv.module_name,
      severity: adv.severity ?? 'low',
      title: adv.title ?? '',
      url: adv.url ?? '',
      range: adv.vulnerable_versions ?? '',
      fixAvailable: false,
      ...(adv.patched_versions ? { fixSuggestion: `update ${adv.module_name} to ${adv.patched_versions}` } : {}),
    });
  }
  summary.total = list.length;
  for (const v of list) {
    if (v.severity === 'critical') summary.critical += 1;
    else if (v.severity === 'high') summary.high += 1;
    else if (v.severity === 'moderate') summary.moderate += 1;
    else summary.low += 1;
  }
  list.sort((a, b) => (severityRank[a.severity] ?? 9) - (severityRank[b.severity] ?? 9));
  summary.details = list;
  summary.top = list.slice(0, 10).map(({ name, severity, title }) => ({ name, severity, title }));
  return summary;
}

export function parseOutdated(json: unknown): OutdatedSummary {
  const root = (json ?? {}) as Record<string, { current: string; wanted: string; latest: string }>;
  const summary: OutdatedSummary = { count: 0, major: [], minor: [] };
  for (const [name, v] of Object.entries(root)) {
    summary.count += 1;
    const cur = v.current.split('.')[0];
    const latest = v.latest.split('.')[0];
    const item = { name, current: v.current, wanted: v.wanted, latest: v.latest };
    if (cur !== latest) summary.major.push(item);
    else summary.minor.push(item);
  }
  return summary;
}

function licenseOf(pkg: unknown): string | null {
  const p = (pkg ?? {}) as { license?: string | { type?: string } | { type?: string }[] };
  const lic = p.license;
  if (typeof lic === 'string') return lic;
  if (Array.isArray(lic)) return lic.map((l) => l.type ?? '').filter(Boolean).join(' / ') || null;
  if (lic && typeof lic === 'object') return lic.type ?? null;
  return null;
}

/** Read every node_modules package's `license` field (no network) and
 *  summarize counts by license, flagging non-permissive ones. */
export function scanLicenses(dir: string): LicenseSummary {
  const summary: LicenseSummary = { available: false, total: 0, counts: {}, nonPermissive: [] };
  const modulesDir = join(dir, 'node_modules');
  if (!existsSync(modulesDir)) return summary;
  summary.available = true;
  let entries: { name: string; isDirectory: () => boolean }[];
  try {
    entries = readdirSync(modulesDir, { withFileTypes: true });
  } catch {
    return summary;
  }
  const readPkg = (name: string): void => {
    try {
      const pkg = JSON.parse(readFileSync(join(modulesDir, name, 'package.json'), 'utf8')) as unknown;
      const lic = licenseOf(pkg) ?? 'UNKNOWN';
      summary.counts[lic] = (summary.counts[lic] ?? 0) + 1;
      summary.total += 1;
      if (NON_PERMISSIVE.test(lic)) summary.nonPermissive.push(name);
    } catch {
      // Unreadable package.json: skip it, don't fail the whole audit.
    }
  };
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith('.')) continue;
    if (e.name.startsWith('@')) {
      // Scoped packages: node_modules/@scope/name
      try {
        for (const sub of readdirSync(join(modulesDir, e.name), { withFileTypes: true })) {
          if (sub.isDirectory()) readPkg(`${e.name}/${sub.name}`);
        }
      } catch {
        // Skip unreadable scope dirs.
      }
    } else {
      readPkg(e.name);
    }
  }
  return summary;
}

async function runJson(cmd: string, args: string[], cwd: string): Promise<unknown | null> {
  try {
    const { stdout } = await run(cmd, args, { cwd, maxBuffer: 10 * 1024 * 1024 });
    return stdout.trim() ? JSON.parse(stdout) : null;
  } catch (err) {
    // npm exits non-zero when it finds vulnerabilities / outdated deps;
    // the JSON is still on stdout.
    const e = err as { stdout?: string };
    if (e.stdout?.trim()) {
      try {
        return JSON.parse(e.stdout);
      } catch {
        return null;
      }
    }
    return null;
  }
}

export async function auditDirectory(dir: string): Promise<{
  audit: AuditSummary;
  outdated: OutdatedSummary;
  licenses: LicenseSummary;
}> {
  const auditJson = await runJson('npm', ['audit', '--json'], dir);
  const outdatedJson = await runJson('npm', ['outdated', '--json'], dir);
  return { audit: parseAudit(auditJson), outdated: parseOutdated(outdatedJson), licenses: scanLicenses(dir) };
}

export function auditToMarkdown(
  dir: string,
  audit: AuditSummary,
  outdated: OutdatedSummary,
  licenses?: LicenseSummary,
): string {
  const lines = [
    `## Dependency audit — ${dir}`,
    ``,
    `- Vulnerabilities: ${audit.total} total (critical ${audit.critical}, high ${audit.high}, moderate ${audit.moderate}, low ${audit.low})`,
    `- Outdated packages: ${outdated.count} (${outdated.major.length} major, ${outdated.minor.length} minor)`,
    ``,
  ];
  if (audit.details.length > 0) {
    lines.push(`### Vulnerabilities`);
    for (const v of audit.details) {
      lines.push(`- [${v.severity}] **${v.name}** — ${v.title}`);
      if (v.url) lines.push(`  - Advisory: ${v.url}`);
      if (v.range) lines.push(`  - Affected: ${v.range}`);
      if (v.fixSuggestion) lines.push(`  - Fix: ${v.fixSuggestion}`);
      else if (v.fixAvailable === false) lines.push(`  - Fix: no fix available — review the advisory`);
    }
    lines.push(``);
  }
  if (outdated.major.length > 0) {
    lines.push(`### Major updates available`);
    for (const d of outdated.major) lines.push(`- **${d.name}**: ${d.current} → ${d.latest} (wanted ${d.wanted})`);
    lines.push(``);
  }
  if (licenses) {
    if (!licenses.available) {
      lines.push(`### Licenses`, ``, `_Licenses unavailable (run npm install)._`, ``);
    } else {
      lines.push(`### Licenses (${licenses.total} packages)`);
      for (const [lic, count] of Object.entries(licenses.counts).sort((a, b) => b[1] - a[1])) {
        lines.push(`- ${lic}: ${count}`);
      }
      if (licenses.nonPermissive.length > 0) {
        lines.push(
          ``,
          `⚠ Non-permissive licenses detected: ${licenses.nonPermissive.map((n) => `**${n}**`).join(', ')} — check compatibility before distributing.`,
        );
      }
      lines.push(``);
    }
  }
  if (audit.total === 0 && outdated.count === 0) lines.push(`_Clean: no vulnerabilities and no outdated packages._`, ``);
  lines.push(`> Generated by maintainer-kit.`);
  return lines.join('\n');
}
