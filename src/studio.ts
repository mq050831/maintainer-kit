// AI Studio: local 6-tab web console for maintainer-kit.
//
// Started by the CLI as `maintainer-kit studio --port 4173`, it serves
// one self-contained page plus a small JSON API on the loopback
// interface. Everything runs offline on the demo fixtures: the data
// comes from the shared AI tool layer (ai-tools.ts), the benchmark
// from benchmark.ts, the MCP tester from mcp-server.ts, and the
// guardrail sandbox from ai-context.ts. No model calls, no external
// requests, no SVG, and no new dependencies: the page is inline CSS
// and JS only, the health gauge is drawn on canvas, and every number
// shown is read from the data payloads at render time.

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { MCP_TOOLS, runMaintainerTool, type McpToolDef } from './ai-tools.js';
import { runBenchmark, type BenchmarkReport } from './benchmark.js';
import { handleMcpRequest } from './mcp-server.js';
import { redactSensitiveText } from './ai-context.js';
import { INTENT_ROUTES } from './ai-semantic.js';
import { DEMO_REPO } from './demo.js';

export interface StudioOptions {
  port?: number;
  host?: string;
}

export interface StudioHandle {
  port: number;
  url: string;
  close(): Promise<void>;
}

export interface StudioData {
  overview: unknown;
  review: unknown;
  triage: unknown;
  health: unknown;
  benchmark: BenchmarkReport;
  tools: McpToolDef[];
}

/**
 * Build the studio payload from the demo tool calls. The overview,
 * review, triage, and health values are the structured data payloads
 * of the matching maintainer tools, so the page shows exactly what
 * the MCP server and CLI report for the same fixtures.
 */
export async function buildStudioData(): Promise<StudioData> {
  const [overview, review, triage, health] = await Promise.all([
    runMaintainerTool('maintainer_demo_overview', {}),
    runMaintainerTool('maintainer_hybrid_pr_review', { demo: true }),
    runMaintainerTool('maintainer_semantic_triage', { demo: true }),
    runMaintainerTool('maintainer_health', { demo: true }),
  ]);
  return {
    overview: overview.data,
    review: review.data,
    triage: triage.data,
    health: health.data,
    benchmark: runBenchmark(),
    tools: MCP_TOOLS,
  };
}

// ---------------------------------------------------------------------------
// Small narrowing helpers for the unknown tool payloads. Rendering never
// assumes a field exists: a missing value renders as a plain dash or an
// empty state instead of crashing the page.
// ---------------------------------------------------------------------------

type RecordValue = Record<string, unknown>;

function asRecord(value: unknown): RecordValue {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as RecordValue)
    : {};
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function fmt(value: unknown): string {
  const n = asNumber(value);
  return n === null ? '-' : n.toLocaleString('en-US');
}

function fmtFixed(value: unknown, digits: number): string {
  const n = asNumber(value);
  return n === null ? '-' : n.toFixed(digits);
}

/**
 * Escape text for HTML. URL schemes are broken up with spaces so the
 * rendered page never contains a scheme reference, keeping the page
 * free of anything that looks like an external request.
 */
function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/https:\/\//g, 'https: / /')
    .replace(/http:\/\//g, 'http: / /');
}

/**
 * Serialize the payload for the embedded JSON script block. Angle
 * brackets and ampersands become unicode escapes so no string in the
 * data can close the script block, and URL slashes are escaped so the
 * page carries no scheme reference.
 */
function jsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
    .replace(/:\/\//g, ':\\/\\/');
}

function statCard(label: string, value: string, note = ''): string {
  const noteHtml = note === '' ? '' : `<div class="stat-note">${esc(note)}</div>`;
  return `<div class="stat"><div class="stat-label">${esc(label)}</div>`
    + `<div class="stat-value">${esc(value)}</div>${noteHtml}</div>`;
}

// ---------------------------------------------------------------------------
// Tab panels. Each builder reads only from the StudioData payload.
// ---------------------------------------------------------------------------

function reviewPanel(data: StudioData): string {
  const review = asRecord(data.review);
  const inner = asRecord(review.review);
  const grounding = asRecord(review.grounding);
  const ownersByFile = asRecord(review.ownersByFile);
  const unowned = new Set(asArray(review.unownedFiles).map((f) => String(f)));
  const prNumber = fmt(review.prNumber);
  const title = asString(inner.title);
  const risk = asString(inner.risk, 'unknown');
  const verdict = asString(inner.verdict);

  const ownerRows = Object.keys(ownersByFile).sort().map((file) => {
    const owners = asArray(ownersByFile[file]).map((o) => String(o));
    const isUnowned = unowned.has(file) || owners.length === 0;
    const ownersText = owners.length > 0 ? owners.join(', ') : 'none (unowned)';
    return `<tr${isUnowned ? ' class="unowned"' : ''}><td><code>${esc(file)}</code></td>`
      + `<td>${esc(ownersText)}</td></tr>`;
  }).join('\n');

  const findings = asArray(grounding.verified).map((raw) => {
    const f = asRecord(raw);
    return `<li><span class="pill">${esc(asString(f.severity))}</span> `
      + `<code>${esc(asString(f.file))}</code> ${esc(asString(f.message))}</li>`;
  }).join('\n');
  const filtered = asArray(grounding.filteredOut).map((raw) => {
    const f = asRecord(raw);
    const issues = asArray(f.issues).map((i) => String(i)).join('; ');
    return `<li><span class="pill pill-bad">filtered</span> `
      + `<code>${esc(asString(f.file))}</code> ${esc(asString(f.message))} (${esc(issues)})</li>`;
  }).join('\n');

  const packetText = asString(review.packetText);

  return `<section class="panel active" id="panel-review" role="tabpanel">
  <div class="card">
    <h2>Hybrid PR review: PR #${esc(prNumber)}</h2>
    <p class="muted">${esc(title)}${verdict === '' ? '' : ` Verdict: ${esc(verdict)}.`}</p>
    <div class="stats">
      ${statCard('Raw context tokens', fmt(review.rawTokens))}
      ${statCard('Compressed tokens', fmt(review.compressedTokens))}
      ${statCard('Compression saved', `${fmtFixed(review.compressionRatio, 1)}%`)}
      ${statCard('Redactions', fmt(review.redactedCount))}
      ${statCard('Risk', risk)}
      ${statCard('Grounding score', `${fmt(review.groundingScore)} / 100`)}
    </div>
    <h3>CODEOWNERS match</h3>
    <table>
      <thead><tr><th>File</th><th>Owners</th></tr></thead>
      <tbody>
${ownerRows || '<tr><td colspan="2">No changed files in the payload.</td></tr>'}
      </tbody>
    </table>
    <p class="muted">Unowned files are highlighted. Unowned count: ${esc(unowned.size)}.</p>
    <h3>Verified findings</h3>
    <ul class="findings">${findings || '<li>No verified findings.</li>'}${filtered}</ul>
    <h3>Compressed context packet</h3>
    <pre class="output">${esc(packetText)}</pre>
  </div>
</section>`;
}

function triagePanel(data: StudioData): string {
  const triage = asRecord(data.triage);
  const items = asArray(triage.items);
  const clusters = asArray(triage.clusters);
  const drafts = asArray(triage.drafts);

  const itemRows = items.map((raw) => {
    const item = asRecord(raw);
    const labels = asArray(item.labels).map((l) => String(l)).join(', ');
    const priority = asString(item.priority, '-');
    return `<tr><td>#${esc(fmt(item.number))}</td><td>${esc(asString(item.title))}</td>`
      + `<td><span class="pill pill-${esc(priority.toLowerCase())}">${esc(priority)}</span></td>`
      + `<td>${esc(labels)}</td></tr>`;
  }).join('\n');

  const clusterRows = clusters.map((raw) => {
    const cluster = asRecord(raw);
    const ids = asArray(cluster.ids).map((id) => `#${String(id)}`).join(', ');
    const pairs = asArray(cluster.pairs).map((pairRaw) => {
      const pair = asRecord(pairRaw);
      return `#${asString(pair.a)} and #${asString(pair.b)} similarity ${fmtFixed(pair.similarity, 3)}`;
    }).join('; ');
    return `<tr><td>${esc(ids)}</td><td>${esc(pairs)}</td></tr>`;
  }).join('\n');

  const draftItems = drafts.map((raw) => {
    const draft = asRecord(raw);
    return `<li><strong>#${esc(fmt(draft.number))}</strong> ${esc(asString(draft.text))}</li>`;
  }).join('\n');

  return `<section class="panel" id="panel-triage" role="tabpanel">
  <div class="card">
    <h2>TF-IDF semantic triage</h2>
    <p class="muted">Bilingual TF-IDF priorities, duplicate clusters, and reply drafts from the demo issues.</p>
    <div class="stats">
      ${statCard('Open issues', fmt(items.length))}
      ${statCard('Duplicate clusters', fmt(clusters.length))}
      ${statCard('Reply drafts', fmt(drafts.length))}
    </div>
    <h3>Issue priorities</h3>
    <table>
      <thead><tr><th>Issue</th><th>Title</th><th>Priority</th><th>Labels</th></tr></thead>
      <tbody>
${itemRows || '<tr><td colspan="4">No issues in the payload.</td></tr>'}
      </tbody>
    </table>
    <h3>Duplicate clusters</h3>
    <table>
      <thead><tr><th>Cluster</th><th>Pair similarities</th></tr></thead>
      <tbody>
${clusterRows || '<tr><td colspan="2">No duplicate clusters found.</td></tr>'}
      </tbody>
    </table>
    <h3>Reply drafts</h3>
    <ul class="findings">${draftItems || '<li>No reply drafts.</li>'}</ul>
  </div>
</section>`;
}

function assistantPanel(): string {
  const routeChips = INTENT_ROUTES
    .map((route) => `<span class="chip">${esc(route)}</span>`)
    .join('\n      ');
  return `<section class="panel" id="panel-assistant" role="tabpanel">
  <div class="card">
    <h2>Assistant</h2>
    <p class="muted">Ask in English or Chinese. The query is routed over ${esc(INTENT_ROUTES.length)} intent routes and answered with the matching demo tool. The routing trace and answer appear below.</p>
    <div class="ask-row">
      <input type="text" id="ask-input" placeholder="Ask about health, triage, release readiness, and more" aria-label="Assistant query">
      <button type="button" class="btn btn-primary" id="ask-button">Ask</button>
    </div>
    <pre class="output" id="ask-output">No query yet.</pre>
    <h3>Intent routes (${esc(INTENT_ROUTES.length)})</h3>
    <div class="chips">
      ${routeChips}
    </div>
  </div>
</section>`;
}

function dashboardPanel(data: StudioData): string {
  const health = asRecord(data.health);
  const areas = asRecord(health.areas);
  const overview = asRecord(data.overview);
  const gate = asRecord(overview.releaseReady);
  const checks = asArray(gate.checks);
  const score = asNumber(health.score) ?? 0;

  const areaLabels: Array<[string, string]> = [
    ['documentation', 'Documentation'],
    ['automation', 'Automation'],
    ['responsiveness', 'Responsiveness'],
    ['community', 'Community'],
  ];
  const areaRows = areaLabels.map(([key, label]) => {
    const area = asRecord(areas[key]);
    const areaScore = asNumber(area.score) ?? 0;
    const max = asNumber(area.max) ?? 0;
    const pct = max > 0 ? Math.round((areaScore / max) * 100) : 0;
    const notes = asArray(area.notes).map((n) => String(n)).join(' ');
    return `<div class="area-row"><span class="area-label">${esc(label)}</span>`
      + `<span class="bar"><span class="bar-fill" style="width:${esc(pct)}%"></span></span>`
      + `<span class="area-score">${esc(fmt(area.score))}/${esc(fmt(area.max))}</span>`
      + `<span class="area-notes">${esc(notes)}</span></div>`;
  }).join('\n');

  const ready = gate.ready === true;
  const blockers = checks
    .map((raw) => asRecord(raw))
    .filter((check) => asString(check.status) === 'fail');
  const gateRows = checks.map((raw) => {
    const check = asRecord(raw);
    const status = asString(check.status, 'unknown');
    return `<tr><td>${esc(asString(check.name))}</td>`
      + `<td><span class="pill pill-status-${esc(status)}">${esc(status)}</span></td>`
      + `<td>${esc(asString(check.detail))}</td></tr>`;
  }).join('\n');
  const blockerText = blockers.length > 0
    ? `Blockers: ${blockers.map((b) => `${asString(b.name)}: ${asString(b.detail)}`).join(' ')}`
    : 'No failing gate checks.';

  // Response-time detail is shown only when the overview payload
  // carries it; the health inputs median is shown either way when
  // present, labelled as what it is.
  const responseTime = asRecord(overview.responseTime);
  const inputs = asRecord(health.inputs);
  let slaHtml = '';
  if (Object.keys(responseTime).length > 0) {
    const withinPct = asNumber(responseTime.withinSlaPct);
    slaHtml = `<h3>First response SLA</h3>
    <div class="stats">
      ${statCard('Median first response', `${fmtFixed(responseTime.medianHours, 1)}h`)}
      ${statCard('90th percentile', `${fmtFixed(responseTime.p90Hours, 1)}h`)}
      ${statCard('Within SLA', withinPct === null ? '-' : `${Math.round(withinPct * 100)}%`, `target ${fmt(responseTime.slaHours)}h`)}
    </div>`;
  } else if (asNumber(inputs.medianFirstResponseHours) !== null) {
    slaHtml = `<h3>First response</h3>
    <div class="stats">
      ${statCard('Median first response', `${fmtFixed(inputs.medianFirstResponseHours, 1)}h`, 'from health inputs')}
    </div>`;
  }

  return `<section class="panel" id="panel-dashboard" role="tabpanel">
  <div class="card">
    <h2>Health and release gate</h2>
    <div class="health-wrap">
      <canvas id="health-gauge" width="220" height="220" data-score="${esc(score)}" aria-label="Health score gauge"></canvas>
      <div class="health-areas">
        <p class="gauge-caption">Health score <strong>${esc(fmt(health.score))} / 100</strong></p>
        ${areaRows}
      </div>
    </div>
    <h3>Release gate</h3>
    <p class="callout ${ready ? 'callout-good' : 'callout-bad'}">Gate status: ${ready ? 'ready to release' : 'not ready to release'}${asString(gate.version) === '' ? '' : ` (${esc(asString(gate.version))})`}. ${esc(blockerText)}</p>
    <table>
      <thead><tr><th>Check</th><th>Status</th><th>Detail</th></tr></thead>
      <tbody>
${gateRows || '<tr><td colspan="3">No gate checks in the payload.</td></tr>'}
      </tbody>
    </table>
    ${slaHtml}
  </div>
</section>`;
}

function toolsPanel(data: StudioData): string {
  const rows = data.tools.map((tool) => (
    `<tr><td><code>${esc(tool.name)}</code></td><td>${esc(tool.description)}</td></tr>`
  )).join('\n');
  const sample = JSON.stringify(
    { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    null,
    2,
  );
  return `<section class="panel" id="panel-tools" role="tabpanel">
  <div class="card">
    <h2>MCP tools (${esc(data.tools.length)})</h2>
    <p class="muted">The native MCP directory. The tester below posts JSON-RPC to the local endpoint and shows the raw response.</p>
    <table>
      <thead><tr><th>Tool</th><th>Description</th></tr></thead>
      <tbody>
${rows}
      </tbody>
    </table>
    <h3>JSON-RPC tester</h3>
    <textarea id="mcp-input" rows="6" aria-label="JSON-RPC request">${esc(sample)}</textarea>
    <div class="ask-row">
      <button type="button" class="btn btn-primary" id="mcp-button">Send request</button>
    </div>
    <pre class="output" id="mcp-output">No request sent yet.</pre>
  </div>
</section>`;
}

function benchmarkPanel(data: StudioData): string {
  const report = data.benchmark;
  const compressionRows = report.compression.map((row) => (
    `<tr><td>${esc(row.scenario)}</td><td>${esc(fmt(row.rawTokens))}</td>`
    + `<td>${esc(fmt(row.baselineTokens))}</td><td>${esc(fmtFixed(row.baselineRatio, 1))}%</td>`
    + `<td>${esc(fmt(row.hybridTokens))}</td><td>${esc(fmtFixed(row.hybridRatio, 1))}%</td>`
    + `<td>${esc(row.note)}</td></tr>`
  )).join('\n');
  const totals = report.compressionTotals;
  const fraction = (n: number, d: number): string => (
    `${n}/${d} (${d === 0 ? '0.0' : ((n / d) * 100).toFixed(1)}%)`
  );
  const retrieval = report.retrieval;
  const guardrailRows = [
    ['Secret redaction recall', fraction(report.redaction.caught, report.redaction.total)],
    ['Grounding interception', fraction(report.grounding.intercepted, report.grounding.total)],
    ['Duplicate retrieval, title Jaccard F1', fmtFixed(retrieval.jaccard.f1, 3)],
    ['Duplicate retrieval, TF-IDF F1', fmtFixed(retrieval.tfidf.f1, 3)],
    ['Intent routing accuracy', fraction(report.routing.correct, report.routing.total)],
    ['Release gate scenarios matching expected verdict', fraction(report.gates.passed, report.gates.total)],
  ].map(([label, value]) => `<tr><td>${esc(label)}</td><td>${esc(value)}</td></tr>`).join('\n');

  return `<section class="panel" id="panel-benchmark" role="tabpanel">
  <div class="card">
    <h2>Ablation benchmark</h2>
    <p class="muted">Measured offline on deterministic fixtures with a token budget of ${esc(fmt(report.budgetTokens))} per PR. Every number below is computed by running the real algorithms.</p>
    <h3>Context compression</h3>
    <table>
      <thead><tr><th>Scenario</th><th>Raw tokens</th><th>Baseline tokens</th><th>Baseline saved</th><th>Hybrid tokens</th><th>Hybrid saved</th><th>Note</th></tr></thead>
      <tbody>
${compressionRows}
      <tr class="total-row"><td>Total (mean saved)</td><td>${esc(fmt(totals.rawTokens))}</td><td>${esc(fmt(totals.baselineTokens))}</td><td>${esc(fmtFixed(totals.baselineMeanRatio, 1))}%</td><td>${esc(fmt(totals.hybridTokens))}</td><td>${esc(fmtFixed(totals.hybridMeanRatio, 1))}%</td><td>Means of the per-scenario saved ratios.</td></tr>
      </tbody>
    </table>
    <h3>Guardrails and retrieval</h3>
    <table>
      <thead><tr><th>Task</th><th>Measured result</th></tr></thead>
      <tbody>
${guardrailRows}
      </tbody>
    </table>
    <h3>Guardrail sandbox</h3>
    <p class="muted">Paste text with a planted secret and run the redactor. The count by category and the redacted text appear below.</p>
    <textarea id="guardrail-input" rows="4" aria-label="Guardrail sandbox text" placeholder="Paste text to redact"></textarea>
    <div class="ask-row">
      <button type="button" class="btn btn-primary" id="guardrail-button">Redact</button>
    </div>
    <pre class="output" id="guardrail-output">No text checked yet.</pre>
  </div>
</section>`;
}

// ---------------------------------------------------------------------------
// Page shell: Liquid Glass styling in the same visual language as
// dashboard.ts (frosted cards over a mesh gradient, CSS variables for
// light and dark themes). Inline CSS and JS only.
// ---------------------------------------------------------------------------

const STUDIO_CSS = `
:root {
  --bg: #f8fafc;
  --ink: #0f172a;
  --body: #1e293b;
  --muted: #475569;
  --border: rgba(15, 23, 42, 0.12);
  --accent: #14b8a6;
  --accent-dark: #0d9488;
  --amber: #f59e0b;
  --good: #15803d;
  --good-soft: rgba(22, 163, 74, 0.14);
  --bad: #b91c1c;
  --bad-soft: rgba(220, 38, 38, 0.14);
  --warn: #92400e;
  --warn-soft: rgba(245, 158, 11, 0.18);
  --radius: 20px;
  --radius-sm: 14px;
  --shadow: 0 8px 24px rgba(15, 23, 42, 0.10), 0 2px 6px rgba(15, 23, 42, 0.06);
  --font: system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  --glass-bg: rgba(255, 255, 255, 0.58);
  --glass-hi: rgba(255, 255, 255, 0.80);
  --glass-border: rgba(255, 255, 255, 0.70);
  --glass-specular: rgba(255, 255, 255, 0.75);
  --glass-blur: blur(20px) saturate(170%);
  --chip-bg: rgba(255, 255, 255, 0.65);
  --surface-muted: rgba(255, 255, 255, 0.55);
  --btn-bg: linear-gradient(180deg, rgba(255, 255, 255, 0.85), rgba(255, 255, 255, 0.55));
  --mesh: radial-gradient(1000px 620px at 8% -10%, rgba(94, 234, 212, 0.55), transparent 60%), radial-gradient(900px 560px at 95% -5%, rgba(251, 191, 36, 0.45), transparent 55%), radial-gradient(1100px 700px at 85% 105%, rgba(167, 139, 250, 0.45), transparent 60%), radial-gradient(900px 600px at -5% 100%, rgba(56, 189, 248, 0.45), transparent 55%), linear-gradient(180deg, #e0f2fe 0%, #f0fdfa 45%, #fdf2f8 100%);
}
html[data-theme="dark"] {
  --bg: #0b1120;
  --ink: #f1f5f9;
  --body: #e2e8f0;
  --muted: #b6c2d2;
  --border: rgba(255, 255, 255, 0.14);
  --good: #4ade80;
  --good-soft: rgba(74, 222, 128, 0.16);
  --bad: #f87171;
  --bad-soft: rgba(248, 113, 113, 0.16);
  --warn: #fbbf24;
  --warn-soft: rgba(251, 191, 36, 0.18);
  --shadow: 0 8px 24px rgba(0, 0, 0, 0.45), 0 2px 6px rgba(0, 0, 0, 0.35);
  --glass-bg: rgba(30, 41, 59, 0.48);
  --glass-hi: rgba(148, 163, 184, 0.16);
  --glass-border: rgba(255, 255, 255, 0.16);
  --glass-specular: rgba(255, 255, 255, 0.16);
  --chip-bg: rgba(255, 255, 255, 0.10);
  --surface-muted: rgba(255, 255, 255, 0.07);
  --btn-bg: linear-gradient(180deg, rgba(255, 255, 255, 0.14), rgba(255, 255, 255, 0.06));
  --mesh: radial-gradient(1000px 620px at 8% -10%, rgba(20, 184, 166, 0.50), transparent 60%), radial-gradient(900px 560px at 95% -5%, rgba(245, 158, 11, 0.38), transparent 55%), radial-gradient(1100px 700px at 85% 105%, rgba(139, 92, 246, 0.48), transparent 60%), radial-gradient(900px 600px at -5% 100%, rgba(14, 165, 233, 0.42), transparent 55%), linear-gradient(180deg, #0b1120 0%, #111c33 50%, #1a1033 100%);
}
* { box-sizing: border-box; }
body { font-family: var(--font); font-size: 15px; line-height: 1.55; max-width: 1020px; margin: 0 auto; padding: 24px; color: var(--body); background-color: var(--bg); background-image: var(--mesh); min-height: 100vh; }
body, .card, .btn, .tab, th, td, .callout, .stat, .chip { transition: background-color 0.35s ease, color 0.35s ease, border-color 0.35s ease, box-shadow 0.3s ease; }
header.hero { display: flex; gap: 16px; align-items: center; margin-bottom: 12px; padding: 24px; border-radius: 24px; background: linear-gradient(135deg, rgba(15, 23, 42, 0.86) 0%, rgba(19, 78, 74, 0.78) 62%, rgba(13, 148, 136, 0.72) 100%); -webkit-backdrop-filter: var(--glass-blur); backdrop-filter: var(--glass-blur); border: 1px solid rgba(255, 255, 255, 0.22); box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.28), 0 12px 32px rgba(15, 23, 42, 0.28); color: #e2e8f0; }
.hero-text { flex: 1; min-width: 0; }
h1 { font-size: 30px; line-height: 1.2; margin: 0 0 4px; color: #ffffff; letter-spacing: -0.01em; }
.hero-sub { margin: 0; color: #cbd5e1; }
.accent-bar { height: 6px; border-radius: 999px; margin: 0 8px 24px; background: linear-gradient(90deg, #14b8a6, #5eead4 22%, #f59e0b 48%, #a78bfa 74%, #38bdf8); }
.tabs { display: flex; gap: 4px; flex-wrap: wrap; margin-bottom: 24px; padding: 6px; border-radius: 16px; background: linear-gradient(135deg, var(--glass-hi), var(--glass-bg)); -webkit-backdrop-filter: var(--glass-blur); backdrop-filter: var(--glass-blur); border: 1px solid var(--glass-border); box-shadow: inset 0 1px 0 var(--glass-specular), var(--shadow); }
.tab { font: inherit; font-size: 15px; font-weight: 600; padding: 10px 16px; border: 0; border-radius: 10px; background: none; color: var(--muted); cursor: pointer; }
.tab:hover { color: var(--ink); background: rgba(20, 184, 166, 0.10); }
.tab.active { color: #fff; background: linear-gradient(135deg, #14b8a6, #0d9488); box-shadow: 0 4px 12px rgba(20, 184, 166, 0.35), inset 0 1px 0 rgba(255, 255, 255, 0.35); }
.panel { display: none; }
.panel.active { display: block; animation: panel-in 0.35s ease both; }
@keyframes panel-in { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: translateY(0); } }
.card { background: linear-gradient(135deg, var(--glass-hi), var(--glass-bg) 55%); -webkit-backdrop-filter: var(--glass-blur); backdrop-filter: var(--glass-blur); border: 1px solid var(--glass-border); border-radius: var(--radius); box-shadow: inset 0 1px 0 var(--glass-specular), var(--shadow); padding: 20px 24px; margin-bottom: 24px; }
h2 { font-size: 21px; margin: 0 0 8px; color: var(--ink); letter-spacing: -0.01em; }
h3 { font-size: 16px; margin: 24px 0 8px; color: var(--ink); }
p { margin: 0 0 12px; }
.muted { color: var(--muted); }
.stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; margin: 16px 0; }
.stat { padding: 14px 16px; border-radius: var(--radius-sm); background: var(--surface-muted); border: 1px solid var(--glass-border); box-shadow: inset 0 1px 0 var(--glass-specular); }
.stat-label { font-size: 13px; font-weight: 600; color: var(--muted); }
.stat-value { font-size: 26px; font-weight: 700; color: var(--ink); line-height: 1.25; }
.stat-note { font-size: 13px; color: var(--muted); }
table { border-collapse: collapse; width: 100%; font-size: 14px; font-variant-numeric: tabular-nums; }
th, td { border: 1px solid var(--border); padding: 8px 10px; text-align: left; vertical-align: top; }
th { background: var(--surface-muted); color: var(--ink); white-space: nowrap; }
td { overflow-wrap: break-word; }
tbody tr:hover { background: rgba(20, 184, 166, 0.08); }
tr.unowned td { background: var(--bad-soft); }
tr.total-row td { font-weight: 700; color: var(--ink); }
code { font-size: 13px; overflow-wrap: anywhere; }
.pill { display: inline-block; padding: 1px 8px; border-radius: 999px; font-size: 12px; font-weight: 700; background: var(--chip-bg); border: 1px solid var(--border); color: var(--ink); }
.pill-bad, .pill-p0, .pill-status-fail { background: var(--bad-soft); color: var(--bad); }
.pill-p1, .pill-status-warn, .pill-status-unknown { background: var(--warn-soft); color: var(--warn); }
.pill-status-pass { background: var(--good-soft); color: var(--good); }
.findings { margin: 0; padding-left: 20px; }
.findings li { margin-bottom: 6px; }
.output { white-space: pre-wrap; overflow-wrap: anywhere; font-size: 13px; line-height: 1.5; padding: 14px 16px; border-radius: var(--radius-sm); background: var(--surface-muted); border: 1px solid var(--border); color: var(--body); max-height: 420px; overflow: auto; }
.ask-row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin: 12px 0; }
input[type="text"], textarea { font: inherit; font-size: 14px; color: var(--ink); background: var(--surface-muted); border: 1px solid var(--border); border-radius: 12px; padding: 10px 14px; }
input[type="text"] { flex: 1; min-width: 240px; }
textarea { width: 100%; resize: vertical; }
.btn { font: inherit; font-size: 14px; font-weight: 600; padding: 9px 16px; border-radius: 12px; border: 1px solid var(--glass-border); background: var(--btn-bg); color: var(--ink); cursor: pointer; box-shadow: inset 0 1px 0 var(--glass-specular), 0 2px 8px rgba(15, 23, 42, 0.08); }
.btn:hover { border-color: var(--accent); }
.btn-primary { background: linear-gradient(135deg, #14b8a6, #0d9488); border-color: transparent; color: #fff; }
.chips { display: flex; gap: 8px; flex-wrap: wrap; }
.chip { padding: 4px 12px; border-radius: 999px; font-size: 13px; font-weight: 600; background: var(--chip-bg); border: 1px solid var(--glass-border); color: var(--ink); }
.health-wrap { display: flex; gap: 24px; align-items: flex-start; flex-wrap: wrap; }
#health-gauge { flex: none; border-radius: var(--radius-sm); }
.health-areas { flex: 1; min-width: 280px; }
.gauge-caption { font-size: 16px; color: var(--ink); }
.area-row { display: flex; gap: 10px; align-items: center; margin-bottom: 10px; flex-wrap: wrap; }
.area-label { width: 140px; font-weight: 600; color: var(--ink); }
.bar { background: var(--border); border-radius: 4px; height: 12px; flex: 1; min-width: 120px; overflow: hidden; display: inline-block; }
.bar-fill { display: block; height: 100%; border-radius: 4px; background: linear-gradient(90deg, #14b8a6, #5eead4); }
.area-score { width: 52px; text-align: right; color: var(--ink); }
.area-notes { width: 100%; color: var(--muted); font-size: 13px; }
.callout { padding: 10px 14px; border-radius: 8px; border: 1px solid var(--border); border-left: 4px solid var(--muted); background: var(--surface-muted); }
.callout-good { background: var(--good-soft); border-left-color: var(--good); }
.callout-bad { background: var(--bad-soft); border-left-color: var(--bad); }
footer { color: var(--muted); font-size: 13px; border-top: 1px solid var(--border); padding-top: 12px; }
@media (max-width: 640px) {
  body { padding: 16px; }
  .card { padding: 16px; }
  header.hero { padding: 16px; flex-wrap: wrap; }
  .area-label { width: 110px; }
}
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { animation: none !important; transition: none !important; }
}
`;

// Client behaviour: tab switching, theme toggle, canvas gauge, and
// the three POST testers. Written without template literals so it can
// live inside this module untouched. All requests are relative, so
// the page makes no external requests.
const STUDIO_JS = `
(function () {
  var root = document.documentElement;
  function byId(id) { return document.getElementById(id); }

  var tabs = document.querySelectorAll('.tab');
  tabs.forEach(function (tab) {
    tab.addEventListener('click', function () {
      var name = tab.getAttribute('data-tab');
      tabs.forEach(function (t) {
        var on = t === tab;
        t.classList.toggle('active', on);
        t.setAttribute('aria-selected', on ? 'true' : 'false');
      });
      document.querySelectorAll('.panel').forEach(function (panel) {
        panel.classList.toggle('active', panel.id === 'panel-' + name);
      });
      if (name === 'dashboard') drawGauge();
    });
  });

  var themeBtn = byId('theme-toggle');
  if (themeBtn) {
    themeBtn.addEventListener('click', function () {
      var next = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      root.setAttribute('data-theme', next);
      themeBtn.textContent = next === 'dark' ? 'Light mode' : 'Dark mode';
      drawGauge();
    });
  }

  function drawGauge() {
    var canvas = byId('health-gauge');
    if (!canvas || !canvas.getContext) return;
    var score = Number(canvas.getAttribute('data-score')) || 0;
    var clamped = Math.max(0, Math.min(100, score));
    var dark = root.getAttribute('data-theme') === 'dark';
    var ctx = canvas.getContext('2d');
    var size = canvas.width;
    var center = size / 2;
    var radius = center - 24;
    ctx.clearRect(0, 0, size, size);
    ctx.lineWidth = 20;
    ctx.lineCap = 'round';
    ctx.strokeStyle = dark ? 'rgba(255, 255, 255, 0.14)' : 'rgba(15, 23, 42, 0.12)';
    ctx.beginPath();
    ctx.arc(center, center, radius, 0, Math.PI * 2);
    ctx.stroke();
    var color = clamped >= 80 ? '#14b8a6' : clamped >= 50 ? '#f59e0b' : '#dc2626';
    ctx.strokeStyle = color;
    ctx.beginPath();
    ctx.arc(center, center, radius, -Math.PI / 2, -Math.PI / 2 + (clamped / 100) * Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = dark ? '#f1f5f9' : '#0f172a';
    ctx.font = '700 44px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(clamped), center, center - 10);
    ctx.font = '400 15px system-ui, sans-serif';
    ctx.fillStyle = dark ? '#b6c2d2' : '#475569';
    ctx.fillText('/ 100', center, center + 26);
  }
  drawGauge();

  function postJson(path, payload, output, format) {
    output.textContent = 'Working...';
    fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload)
    }).then(function (res) {
      return res.text().then(function (text) {
        var parsed = null;
        try { parsed = text === '' ? null : JSON.parse(text); } catch (e) { parsed = null; }
        output.textContent = format(res.status, parsed, text);
      });
    }).catch(function (err) {
      output.textContent = 'Request failed: ' + err.message;
    });
  }

  var askButton = byId('ask-button');
  var askInput = byId('ask-input');
  var askOutput = byId('ask-output');
  function ask() {
    var query = askInput.value.trim();
    if (query === '') { askOutput.textContent = 'Type a query first.'; return; }
    postJson('/api/ask', { query: query }, askOutput, function (status, parsed, text) {
      if (parsed && typeof parsed.text === 'string') return parsed.text;
      return 'Status ' + status + ': ' + text;
    });
  }
  if (askButton) askButton.addEventListener('click', ask);
  if (askInput) {
    askInput.addEventListener('keydown', function (event) {
      if (event.key === 'Enter') ask();
    });
  }

  var mcpButton = byId('mcp-button');
  var mcpInput = byId('mcp-input');
  var mcpOutput = byId('mcp-output');
  if (mcpButton) {
    mcpButton.addEventListener('click', function () {
      var payload;
      try {
        payload = JSON.parse(mcpInput.value);
      } catch (e) {
        mcpOutput.textContent = 'Request is not valid JSON: ' + e.message;
        return;
      }
      postJson('/api/mcp', payload, mcpOutput, function (status, parsed, text) {
        if (status === 204) return 'Status 204: notification accepted, no response body.';
        if (parsed !== null) return JSON.stringify(parsed, null, 2);
        return 'Status ' + status + ': ' + text;
      });
    });
  }

  var guardrailButton = byId('guardrail-button');
  var guardrailInput = byId('guardrail-input');
  var guardrailOutput = byId('guardrail-output');
  if (guardrailButton) {
    guardrailButton.addEventListener('click', function () {
      postJson('/api/guardrail', { text: guardrailInput.value }, guardrailOutput, function (status, parsed, text) {
        if (parsed && typeof parsed.text === 'string') {
          var lines = ['Redactions: ' + parsed.count];
          var byCategory = parsed.byCategory || {};
          Object.keys(byCategory).forEach(function (key) {
            if (byCategory[key] > 0) lines.push(key + ': ' + byCategory[key]);
          });
          lines.push('', parsed.text);
          return lines.join('\\n');
        }
        return 'Status ' + status + ': ' + text;
      });
    });
  }
})();
`;

const TABS: Array<{ id: string; label: string }> = [
  { id: 'review', label: 'PR Review' },
  { id: 'triage', label: 'Semantic Triage' },
  { id: 'assistant', label: 'Assistant' },
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'tools', label: 'MCP Tools' },
  { id: 'benchmark', label: 'Benchmark' },
];

/**
 * Render the whole studio as one self-contained HTML page. The data
 * payload is embedded as a JSON script block and also rendered into
 * the panels server side, so the measured numbers are visible even
 * before any client script runs.
 */
export function renderStudioHtml(data: StudioData): string {
  const tabButtons = TABS.map((tab, index) => (
    `<button type="button" class="tab${index === 0 ? ' active' : ''}" data-tab="${esc(tab.id)}" role="tab" aria-selected="${index === 0 ? 'true' : 'false'}">${esc(tab.label)}</button>`
  )).join('\n      ');
  return `<!DOCTYPE html>
<html lang="en" data-theme="light">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Maintainer-Kit AI Studio</title>
<style>${STUDIO_CSS}</style>
</head>
<body>
<header class="hero">
  <div class="hero-text">
    <h1>Maintainer-Kit AI Studio</h1>
    <p class="hero-sub">Local console for ${esc(DEMO_REPO)} demo data. Fully offline, no external requests.</p>
  </div>
  <button type="button" class="btn" id="theme-toggle">Dark mode</button>
</header>
<div class="accent-bar"></div>
<nav class="tabs" role="tablist" aria-label="AI Studio tabs">
      ${tabButtons}
</nav>
<main>
${reviewPanel(data)}
${triagePanel(data)}
${assistantPanel()}
${dashboardPanel(data)}
${toolsPanel(data)}
${benchmarkPanel(data)}
</main>
<footer>Generated by maintainer-kit. Demo fixtures only, no GitHub API calls were made.</footer>
<script type="application/json" id="studio-data">${jsonForScript(data)}</script>
<script>${STUDIO_JS}</script>
</body>
</html>
`;
}

// ---------------------------------------------------------------------------
// HTTP server
// ---------------------------------------------------------------------------

const MAX_BODY_BYTES = 64 * 1024;

function sendJson(res: ServerResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Read and parse a JSON request body with a size cap. */
async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    total += buffer.length;
    if (total > MAX_BODY_BYTES) {
      throw new HttpError(413, `Request body too large. Limit is ${MAX_BODY_BYTES} bytes.`);
    }
    chunks.push(buffer);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (text.trim() === '') {
    throw new HttpError(400, 'Request body must be a JSON object.');
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new HttpError(400, 'Request body is not valid JSON.');
  }
}

function bodyRecord(body: unknown): RecordValue {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'Request body must be a JSON object.');
  }
  return body as RecordValue;
}

/**
 * Start the studio server. The demo payload is built once at startup
 * and cached, so page loads are instant and every visitor sees the
 * same measured numbers. Defaults to port 4173 on 127.0.0.1; port 0
 * picks a free port, which the tests use.
 */
export async function startStudio(opts: StudioOptions = {}): Promise<StudioHandle> {
  const host = opts.host ?? '127.0.0.1';
  const requestedPort = opts.port ?? 4173;
  const data = await buildStudioData();
  const html = renderStudioHtml(data);

  const server = createServer((req, res) => {
    void (async () => {
      try {
        const url = new URL(req.url ?? '/', 'http://localhost');
        const path = url.pathname;
        const method = req.method ?? 'GET';

        if (method === 'GET' && path === '/') {
          res.writeHead(200, {
            'content-type': 'text/html; charset=utf-8',
            'content-length': Buffer.byteLength(html),
          });
          res.end(html);
          return;
        }
        if (method === 'GET' && path === '/api/benchmark') {
          sendJson(res, 200, data.benchmark);
          return;
        }
        if (method === 'GET' && path === '/api/tools') {
          sendJson(res, 200, { tools: data.tools });
          return;
        }
        if (method === 'POST' && path === '/api/ask') {
          const body = bodyRecord(await readJsonBody(req));
          const query = body.query;
          if (typeof query !== 'string' || query.trim() === '') {
            throw new HttpError(400, 'Missing query: POST /api/ask needs a non-empty "query" string.');
          }
          const result = await runMaintainerTool('maintainer_ask', { query });
          sendJson(res, 200, { text: result.text, data: result.data });
          return;
        }
        if (method === 'POST' && path === '/api/mcp') {
          const body = await readJsonBody(req);
          const response = await handleMcpRequest(body);
          if (response === null) {
            res.writeHead(204);
            res.end();
            return;
          }
          sendJson(res, 200, response);
          return;
        }
        if (method === 'POST' && path === '/api/guardrail') {
          const body = bodyRecord(await readJsonBody(req));
          const text = body.text;
          if (typeof text !== 'string') {
            throw new HttpError(400, 'Missing text: POST /api/guardrail needs a "text" string.');
          }
          sendJson(res, 200, redactSensitiveText(text));
          return;
        }
        sendJson(res, 404, { error: `Unknown route: ${method} ${path}` });
      } catch (err) {
        if (err instanceof HttpError) {
          if (!res.headersSent) sendJson(res, err.status, { error: err.message });
          else res.end();
          return;
        }
        const message = err instanceof Error ? err.message : String(err);
        if (!res.headersSent) sendJson(res, 500, { error: message });
        else res.end();
      }
    })();
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(requestedPort, host, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const address = server.address();
  const port = address !== null && typeof address === 'object' ? address.port : requestedPort;

  return {
    port,
    url: `http://${host}:${port}`,
    close(): Promise<void> {
      return new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (err) reject(err);
          else resolve();
        });
        // Drop keep-alive sockets so close resolves promptly even
        // when a client (fetch in tests) holds a connection open.
        server.closeAllConnections();
      });
    },
  };
}
