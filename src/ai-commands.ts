// CLI-facing wrappers for the AI commands. Each function takes plain
// options (cli.ts adapts its Flags into these) and delegates to the
// shared tool layer in ai-tools.ts, so the CLI, the MCP server, and the
// AI Studio all run the same implementations. The benchmark wrapper
// pairs the offline report with its Markdown rendering.
//
// Data source rule, inherited from ai-tools.ts: demo true, or no repo,
// runs offline on the demo fixtures. A repo without demo goes live
// through the GitHub API with the environment token.

import { runMaintainerTool, type ToolResult } from './ai-tools.js';
import {
  benchmarkToMarkdown,
  runBenchmark,
  type BenchmarkReport,
} from './benchmark.js';

export type { ToolResult };
export type { BenchmarkReport };

export interface AiReviewOptions {
  repo?: string;
  prNumber?: number;
  demo?: boolean;
  /** Context packet token budget, forwarded to the tool layer. */
  budget?: number;
}

/** Hybrid PR review: compression, CODEOWNERS match, grounding check. */
export function runAiReview(opts: AiReviewOptions = {}): Promise<ToolResult> {
  return runMaintainerTool('maintainer_hybrid_pr_review', {
    ...(opts.repo !== undefined ? { repo: opts.repo } : {}),
    ...(opts.prNumber !== undefined ? { prNumber: opts.prNumber } : {}),
    ...(opts.demo !== undefined ? { demo: opts.demo } : {}),
    ...(opts.budget !== undefined ? { budgetTokens: opts.budget } : {}),
  });
}

export interface AskOptions {
  query: string;
  repo?: string;
  demo?: boolean;
}

/**
 * Bilingual natural-language assistant. With no repo (or demo true) it
 * answers from the offline demo fixtures; with a repo it runs the
 * routed tools against that repo.
 */
export function runAsk(opts: AskOptions): Promise<ToolResult> {
  return runMaintainerTool('maintainer_ask', {
    query: opts.query,
    ...(opts.repo !== undefined && opts.demo !== true ? { repo: opts.repo } : {}),
  });
}

export interface SemanticTriageOptions {
  repo?: string;
  demo?: boolean;
}

/** TF-IDF semantic triage: priorities, duplicate clusters, reply drafts. */
export function runSemanticTriage(
  opts: SemanticTriageOptions = {},
): Promise<ToolResult> {
  return runMaintainerTool('maintainer_semantic_triage', {
    ...(opts.repo !== undefined ? { repo: opts.repo } : {}),
    ...(opts.demo !== undefined ? { demo: opts.demo } : {}),
  });
}

/**
 * Run the offline ablation benchmark and render it. Fully offline and
 * deterministic: no network, no token, no clocks.
 */
export function runBenchmarkCommand(): { text: string; data: BenchmarkReport } {
  const data = runBenchmark();
  return { text: benchmarkToMarkdown(data), data };
}
