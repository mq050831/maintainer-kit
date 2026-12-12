// Bilingual TF-IDF semantic engine (Stage 2 of the AI layer).
//
// Zero dependency English and Chinese text similarity: light English
// stemming, CJK unigram plus bigram tokenization, TF-IDF vectors with
// title weighting, duplicate clustering, Discussions to issue matching,
// and keyword based bilingual intent routing over 16 routes.
//
// The TF-IDF weighting follows formula (3) of the design spec:
//   idf(t) = ln((N + 1) / (df(t) + 1)) + 1
//   weight(t, d) = tf(t, d) * idf(t)
// where tf is the raw count in the weighted token multiset (title tokens
// count twice, body tokens count once). Everything here is deterministic:
// no clocks, no randomness, and ties always break by a fixed order.

export interface SemanticDoc {
  id: string;
  title: string;
  body?: string;
}

// ---------------------------------------------------------------------------
// Stemming
// ---------------------------------------------------------------------------

/**
 * Light suffix stemming for one English word. Input is assumed lowercase
 * (it is lowercased again defensively). The rules are conservative: words
 * of length 3 or less are returned unchanged and the result is never empty.
 * The goal is only to fold common inflections together, for example
 * crashing and crashed both become crash, and issues becomes issue.
 */
export function stemEnglish(word: string): string {
  const w = word.toLowerCase();
  if (w.length <= 3) return w;

  let stem = w;

  if (stem.endsWith('iness') && stem.length >= 7) {
    // readiness -> ready
    stem = `${stem.slice(0, -5)}y`;
  } else if (stem.endsWith('ness') && stem.length >= 7) {
    // darkness -> dark
    stem = stem.slice(0, -4);
  } else if (stem.endsWith('ies') && stem.length >= 5) {
    // studies -> study, replies -> reply
    stem = `${stem.slice(0, -3)}y`;
  } else if (stem.endsWith('sses')) {
    // classes -> class
    stem = stem.slice(0, -2);
  } else if (/(?:s|x|z|ch|sh)es$/.test(stem) && stem.length >= 5) {
    // crashes -> crash, boxes -> box, watches -> watch
    stem = stem.slice(0, -2);
  } else if (stem.endsWith('ingly') && stem.length >= 8) {
    stem = trimVerbStem(stem.slice(0, -5));
  } else if (stem.endsWith('edly') && stem.length >= 8) {
    // repeatedly -> repeat
    stem = trimVerbStem(stem.slice(0, -4));
  } else if (stem.endsWith('ing') && stem.length >= 6) {
    // crashing -> crash, running -> run, making -> make
    stem = trimVerbStem(stem.slice(0, -3));
  } else if (stem.endsWith('ed') && stem.length >= 5 && stem.length - 2 >= 3) {
    // crashed -> crash, stopped -> stop
    stem = trimVerbStem(stem.slice(0, -2));
  } else if (stem.endsWith('ment') && stem.length >= 9) {
    // deployment -> deploy, development -> develop
    stem = stem.slice(0, -4);
  } else if (stem.endsWith('ly') && stem.length >= 6) {
    // quickly -> quick, slowly -> slow
    stem = stem.slice(0, -2);
  } else if (
    stem.endsWith('s') &&
    !stem.endsWith('ss') &&
    !stem.endsWith('us') &&
    !stem.endsWith('is')
  ) {
    // issues -> issue, bugs -> bug, notes -> note
    stem = stem.slice(0, -1);
  }

  return stem.length > 0 ? stem : w;
}

/**
 * Clean up a stem left after stripping a verb suffix. A doubled final
 * consonant collapses (runn -> run, stopp -> stop), while a short
 * consonant vowel consonant ending regains its silent e (mak -> make,
 * hop from hoping -> hope). Endings in w, x, or y never regain an e,
 * so fixing stays fix.
 */
function trimVerbStem(stem: string): string {
  if (stem.length < 3) return stem;
  const last = stem[stem.length - 1] as string;
  const prev = stem[stem.length - 2] as string;
  if (last === prev && !'aeioulsz'.includes(last)) {
    return stem.slice(0, -1);
  }
  const beforePrev = stem[stem.length - 3] as string;
  const isVowel = (ch: string): boolean => 'aeiou'.includes(ch);
  if (
    !isVowel(beforePrev) &&
    isVowel(prev) &&
    !isVowel(last) &&
    !'wxy'.includes(last) &&
    stem.length <= 4
  ) {
    return `${stem}e`;
  }
  return stem;
}

// ---------------------------------------------------------------------------
// Tokenization
// ---------------------------------------------------------------------------

const ENGLISH_STOPWORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'to', 'of', 'in', 'on', 'for', 'with',
  'is', 'are', 'be', 'this', 'that', 'it', 'as', 'at', 'by', 'from',
  'when', 'not', 'no', 'yes', 'i', 'we', 'you', 'my', 'our', 'your',
  'if', 'but', 'so', 'do', 'does', 'can', 'could', 'should', 'would',
  'will', 'have', 'has', 'had', 'was', 'were', 'been', 'being', 'am',
]);

const CHINESE_STOPWORDS = new Set([
  '的', '了', '是', '在', '和', '与', '或', '我', '你', '他', '她',
  '我们', '你们', '他们', '这', '那', '个', '就', '都', '也', '还',
  '会', '能', '可以', '请', '吗', '呢', '吧', '不', '没', '有', '把',
  '被', '让', '给', '对', '从', '到', '为', '以', '及', '等',
]);

/**
 * Single characters that count as stopwords on their own: every one
 * character stopword plus each character of the multi character ones,
 * so the unigrams of 我们 or 可以 are dropped as well.
 */
const CHINESE_STOP_CHARS = new Set<string>();
for (const word of CHINESE_STOPWORDS) {
  for (const ch of word) CHINESE_STOP_CHARS.add(ch);
}

function isCjk(ch: string): boolean {
  const code = ch.codePointAt(0) as number;
  return code >= 0x4e00 && code <= 0x9fff;
}

/**
 * Tokenize mixed English and Chinese text in one left to right pass.
 *
 * English: lowercase [a-z0-9]+ words, stopwords dropped, the rest stemmed.
 * Chinese: each run of CJK characters emits every character as a unigram
 * and every adjacent pair as a bigram, interleaved by position. Stopword
 * unigrams are dropped, and so are bigrams made only of stopwords.
 *
 * Duplicates are kept because term frequency matters downstream.
 */
export function tokenize(text: string): string[] {
  const lower = text.toLowerCase();
  const tokens: string[] = [];
  let i = 0;
  while (i < lower.length) {
    const ch = lower[i] as string;
    if (/[a-z0-9]/.test(ch)) {
      let j = i + 1;
      while (j < lower.length && /[a-z0-9]/.test(lower[j] as string)) j += 1;
      const word = lower.slice(i, j);
      if (!ENGLISH_STOPWORDS.has(word)) tokens.push(stemEnglish(word));
      i = j;
    } else if (isCjk(ch)) {
      let j = i + 1;
      while (j < lower.length && isCjk(lower[j] as string)) j += 1;
      const run = lower.slice(i, j);
      for (let k = 0; k < run.length; k += 1) {
        const unigram = run[k] as string;
        if (!CHINESE_STOP_CHARS.has(unigram)) tokens.push(unigram);
        if (k + 1 < run.length) {
          const next = run[k + 1] as string;
          const bigram = unigram + next;
          const onlyStopwords =
            CHINESE_STOP_CHARS.has(unigram) && CHINESE_STOP_CHARS.has(next);
          if (!onlyStopwords && !CHINESE_STOPWORDS.has(bigram)) {
            tokens.push(bigram);
          }
        }
      }
      i = j;
    } else {
      i += 1;
    }
  }
  return tokens;
}

// ---------------------------------------------------------------------------
// TF-IDF index and cosine similarity
// ---------------------------------------------------------------------------

export interface TfidfIndex {
  docs: SemanticDoc[];
  vectors: Array<Map<string, number>>;
  idf: Map<string, number>;
}

/**
 * Build TF-IDF vectors for a set of documents. Title tokens count twice
 * and body tokens count once, so a term that appears once in the title
 * has tf 2. idf uses the smoothed formula ln((N + 1) / (df + 1)) + 1,
 * which keeps every idf at or above 1 and never divides by zero.
 */
export function buildTfidfIndex(docs: SemanticDoc[]): TfidfIndex {
  const weightedTokens: string[][] = docs.map((doc) => {
    const titleTokens = tokenize(doc.title);
    const bodyTokens = doc.body ? tokenize(doc.body) : [];
    return [...titleTokens, ...titleTokens, ...bodyTokens];
  });

  const df = new Map<string, number>();
  for (const tokens of weightedTokens) {
    for (const term of new Set(tokens)) {
      df.set(term, (df.get(term) ?? 0) + 1);
    }
  }

  const n = docs.length;
  const idf = new Map<string, number>();
  for (const [term, count] of df) {
    idf.set(term, Math.log((n + 1) / (count + 1)) + 1);
  }

  const vectors = weightedTokens.map((tokens) => {
    const tf = new Map<string, number>();
    for (const term of tokens) {
      tf.set(term, (tf.get(term) ?? 0) + 1);
    }
    const vector = new Map<string, number>();
    for (const [term, count] of tf) {
      vector.set(term, count * (idf.get(term) as number));
    }
    return vector;
  });

  return { docs: [...docs], vectors, idf };
}

/** Cosine similarity of two sparse vectors. Empty vectors score 0. */
export function cosineSimilarity(
  a: Map<string, number>,
  b: Map<string, number>,
): number {
  if (a.size === 0 || b.size === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (const value of a.values()) normA += value * value;
  for (const value of b.values()) normB += value * value;
  if (normA === 0 || normB === 0) return 0;
  const [smaller, larger] = a.size <= b.size ? [a, b] : [b, a];
  for (const [term, value] of smaller) {
    const other = larger.get(term);
    if (other !== undefined) dot += value * other;
  }
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/** Cosine similarity between two documents of an index, by position. */
export function similarityBetween(index: TfidfIndex, i: number, j: number): number {
  const a = index.vectors[i];
  const b = index.vectors[j];
  if (!a || !b) return 0;
  return cosineSimilarity(a, b);
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

// ---------------------------------------------------------------------------
// Duplicate clustering
// ---------------------------------------------------------------------------

export interface DuplicatePair {
  a: string;
  b: string;
  similarity: number;
}

export interface DuplicateCluster {
  ids: string[];
  pairs: DuplicatePair[];
}

/**
 * Cluster near duplicate documents with union-find over every pair whose
 * TF-IDF cosine similarity reaches the threshold (default 0.5). Only
 * clusters of at least two documents are returned. Ids are sorted, pairs
 * are sorted by similarity descending, clusters are sorted by first id,
 * and similarities are rounded to 3 decimals.
 */
export function clusterDuplicates(
  docs: SemanticDoc[],
  threshold = 0.5,
): DuplicateCluster[] {
  const index = buildTfidfIndex(docs);
  const parent = docs.map((_, i) => i);
  const find = (x: number): number => {
    let root = x;
    while (parent[root] !== root) root = parent[root] as number;
    let current = x;
    while (parent[current] !== root) {
      const next = parent[current] as number;
      parent[current] = root;
      current = next;
    }
    return root;
  };

  interface RawPair {
    i: number;
    j: number;
    similarity: number;
  }
  const rawPairs: RawPair[] = [];
  for (let i = 0; i < docs.length; i += 1) {
    for (let j = i + 1; j < docs.length; j += 1) {
      const similarity = similarityBetween(index, i, j);
      if (similarity >= threshold) {
        rawPairs.push({ i, j, similarity });
        const rootI = find(i);
        const rootJ = find(j);
        if (rootI !== rootJ) parent[rootJ] = rootI;
      }
    }
  }

  const groups = new Map<number, number[]>();
  for (let i = 0; i < docs.length; i += 1) {
    const root = find(i);
    const group = groups.get(root);
    if (group) group.push(i);
    else groups.set(root, [i]);
  }

  const clusters: DuplicateCluster[] = [];
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    const memberSet = new Set(members);
    const ids = members.map((i) => (docs[i] as SemanticDoc).id).sort();
    const pairs: DuplicatePair[] = rawPairs
      .filter((pair) => memberSet.has(pair.i) && memberSet.has(pair.j))
      .map((pair) => {
        const idI = (docs[pair.i] as SemanticDoc).id;
        const idJ = (docs[pair.j] as SemanticDoc).id;
        const [a, b] = idI <= idJ ? [idI, idJ] : [idJ, idI];
        return { a, b, similarity: round3(pair.similarity) };
      })
      .sort(
        (x, y) =>
          y.similarity - x.similarity ||
          x.a.localeCompare(y.a) ||
          x.b.localeCompare(y.b),
      );
    clusters.push({ ids, pairs });
  }

  clusters.sort((x, y) =>
    (x.ids[0] as string).localeCompare(y.ids[0] as string),
  );
  return clusters;
}

/**
 * Weak baseline kept naive on purpose: Jaccard similarity over the
 * whitespace split lowercase word sets of two titles. No stemming and no
 * CJK handling, so two Chinese titles without spaces are each a single
 * token and almost never match. The benchmark compares the TF-IDF engine
 * against this baseline. Two empty titles score 0.
 */
export function titleJaccard(a: string, b: string): number {
  const setA = new Set(a.toLowerCase().split(/\s+/).filter(Boolean));
  const setB = new Set(b.toLowerCase().split(/\s+/).filter(Boolean));
  if (setA.size === 0 || setB.size === 0) return 0;
  let intersection = 0;
  for (const word of setA) {
    if (setB.has(word)) intersection += 1;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

// ---------------------------------------------------------------------------
// Discussions to issue matching
// ---------------------------------------------------------------------------

export interface DiscussionMatch {
  discussionId: string;
  issueId: string;
  similarity: number;
}

/**
 * Match each discussion to its single best issue. One TF-IDF index is
 * built over discussions and issues combined so both sides share the
 * same idf weights. Only matches at or above the threshold (default
 * 0.35) are returned, sorted by similarity descending and rounded to
 * 3 decimals.
 */
export function matchDiscussionsToIssues(
  discussions: SemanticDoc[],
  issues: SemanticDoc[],
  threshold = 0.35,
): DiscussionMatch[] {
  if (discussions.length === 0 || issues.length === 0) return [];
  const index = buildTfidfIndex([...discussions, ...issues]);
  const matches: DiscussionMatch[] = [];
  for (let d = 0; d < discussions.length; d += 1) {
    let bestIssue = -1;
    let bestSimilarity = 0;
    for (let k = 0; k < issues.length; k += 1) {
      const similarity = similarityBetween(index, d, discussions.length + k);
      if (similarity > bestSimilarity) {
        bestSimilarity = similarity;
        bestIssue = k;
      }
    }
    if (bestIssue >= 0 && bestSimilarity >= threshold) {
      matches.push({
        discussionId: (discussions[d] as SemanticDoc).id,
        issueId: (issues[bestIssue] as SemanticDoc).id,
        similarity: round3(bestSimilarity),
      });
    }
  }
  matches.sort(
    (x, y) =>
      y.similarity - x.similarity ||
      x.discussionId.localeCompare(y.discussionId) ||
      x.issueId.localeCompare(y.issueId),
  );
  return matches;
}

// ---------------------------------------------------------------------------
// Bilingual intent routing
// ---------------------------------------------------------------------------

export type IntentRoute =
  | 'health'
  | 'pr-review'
  | 'triage'
  | 'release-notes'
  | 'insights'
  | 'review-queue'
  | 'codeowners'
  | 'response-time'
  | 'release-ready'
  | 'discussions'
  | 'benchmark'
  | 'demo-overview'
  | 'stale'
  | 'contributors'
  | 'first-issue'
  | 'weekly';

/** The 16 routes, in deterministic tie-break order. */
export const INTENT_ROUTES: IntentRoute[] = [
  'health',
  'pr-review',
  'triage',
  'release-notes',
  'insights',
  'review-queue',
  'codeowners',
  'response-time',
  'release-ready',
  'discussions',
  'benchmark',
  'demo-overview',
  'stale',
  'contributors',
  'first-issue',
  'weekly',
];

export interface RouteResult {
  route: IntentRoute;
  confidence: number;
  matched: string[];
  also: IntentRoute[];
  trace: string[];
}

type Keyword = readonly [phrase: string, weight: number];

/**
 * Keyword phrases per route with weights. Multi word and longer phrases
 * weigh more than single words, which is what keeps release notes ahead
 * of release-ready for a notes query while a can we release question
 * still lands on release-ready. When matched phrases overlap in the
 * query, only the longest one counts, so the 发版 inside 发版说明 does
 * not also score for release-ready.
 */
const ROUTE_KEYWORDS: Record<IntentRoute, Keyword[]> = {
  health: [
    ['health score', 5],
    ['repo health', 5],
    ['repository health', 5],
    ['health check', 4],
    ['health', 3],
    ['仓库健康度', 6],
    ['健康度', 4],
    ['仓库健康', 5],
    ['健康检查', 5],
    ['健康', 3],
    ['体检', 3],
  ],
  'pr-review': [
    ['pull request review', 6],
    ['review this pull request', 7],
    ['pull requests', 5],
    ['pull request', 5],
    ['pr review', 5],
    ['review pr', 4],
    ['code review', 5],
    ['review', 2],
    ['pr', 2],
    ['代码审查', 5],
    ['审查这个', 4],
    ['审查', 3],
    ['代码评审', 5],
    ['评审', 3],
  ],
  triage: [
    ['triage', 4],
    ['duplicate issues', 5],
    ['duplicate issue', 5],
    ['duplicates', 3],
    ['duplicate', 3],
    ['dedupe', 3],
    ['open issues', 4],
    ['classify issues', 4],
    ['问题分类', 5],
    ['分类去重', 5],
    ['重复问题', 5],
    ['分类', 3],
    ['去重', 3],
    ['去重复', 4],
    ['整理问题', 4],
  ],
  'release-notes': [
    ['release notes', 6],
    ['release note', 6],
    ['changelog', 4],
    ['版本更新说明', 6],
    ['发版说明', 6],
    ['发布说明', 6],
    ['发行说明', 6],
    ['版本说明', 5],
    ['更新日志', 5],
    ['发布日志', 5],
  ],
  insights: [
    ['bus factor', 6],
    ['insights', 4],
    ['insight', 4],
    ['trends', 3],
    ['trend', 3],
    ['risk', 2],
    ['巴士因子', 6],
    ['数据洞察', 5],
    ['洞察', 4],
    ['趋势分析', 5],
    ['贡献集中度', 5],
    ['风险', 2],
  ],
  'review-queue': [
    ['which prs to review first', 8],
    ['which pr to review first', 8],
    ['review queue', 6],
    ['review first', 5],
    ['which to review', 5],
    ['review priority', 5],
    ['prs to review', 5],
    ['评审队列', 6],
    ['审查队列', 6],
    ['待评审', 4],
    ['待审查', 4],
    ['优先评审', 5],
    ['先审哪个', 5],
    ['审查优先级', 6],
  ],
  codeowners: [
    ['codeowners', 4],
    ['code owners', 5],
    ['code owner', 5],
    ['who owns', 5],
    ['ownership coverage', 6],
    ['ownership', 3],
    ['owns', 3],
    ['owners', 3],
    ['代码归属覆盖', 7],
    ['代码归属', 6],
    ['归属覆盖', 5],
    ['文件归属', 5],
    ['文件负责人', 5],
    ['归属', 3],
    ['负责人', 2],
    ['所有者', 3],
  ],
  'response-time': [
    ['first response time', 7],
    ['first response', 6],
    ['response time', 6],
    ['first reply', 5],
    ['sla', 3],
    ['首响时长', 6],
    ['首次响应', 5],
    ['响应时间', 5],
    ['响应时长', 5],
    ['回复时长', 5],
    ['响应速度', 5],
    ['首响', 4],
  ],
  'release-ready': [
    ['can we release', 7],
    ['ready to release', 7],
    ['release readiness', 6],
    ['release ready', 6],
    ['release checklist', 6],
    ['blocking issues', 5],
    ['blockers', 4],
    ['blocker', 4],
    ['blocking', 3],
    ['能不能发版', 7],
    ['是否可以发布', 7],
    ['可以发版吗', 6],
    ['能发版吗', 6],
    ['能否发布', 5],
    ['发版准备', 6],
    ['发布准备', 6],
    ['发版检查', 6],
    ['发布检查', 6],
    ['上线检查', 5],
    ['阻塞项', 4],
    ['阻塞', 3],
    ['发版', 2],
  ],
  discussions: [
    ['unanswered discussions', 7],
    ['unanswered discussion', 7],
    ['discussions', 4],
    ['discussion', 4],
    ['unanswered', 3],
    ['未回答的讨论', 7],
    ['未回答', 4],
    ['讨论区', 4],
    ['社区问答', 5],
    ['讨论', 3],
    ['问答', 3],
  ],
  benchmark: [
    ['ablation study', 6],
    ['benchmark', 4],
    ['ablation', 4],
    ['消融基准', 6],
    ['消融实验', 6],
    ['基准测试', 5],
    ['性能基准', 5],
    ['消融', 4],
    ['基准', 3],
    ['跑分', 3],
  ],
  'demo-overview': [
    ['demo overview', 6],
    ['overview', 4],
    ['demo', 3],
    ['项目概览', 5],
    ['功能介绍', 5],
    ['演示一下', 4],
    ['概览', 3],
    ['总览', 3],
    ['演示', 3],
    ['介绍', 2],
  ],
  stale: [
    ['stale issues', 6],
    ['stale issue', 6],
    ['stale', 4],
    ['inactive', 3],
    ['长期未更新', 6],
    ['长期无人', 5],
    ['过期的问题', 5],
    ['过期', 3],
    ['陈旧', 3],
    ['沉寂', 3],
    ['无人处理', 4],
  ],
  contributors: [
    ['contributor list', 6],
    ['contributors', 4],
    ['contributor', 4],
    ['贡献者名单', 6],
    ['活跃贡献者', 6],
    ['贡献者', 4],
    ['贡献', 2],
  ],
  'first-issue': [
    ['good first issues', 7],
    ['good first issue', 7],
    ['first issues', 5],
    ['first issue', 5],
    ['beginner friendly', 5],
    ['newcomers', 3],
    ['newcomer', 3],
    ['beginner', 3],
    ['适合新手', 5],
    ['新手任务', 6],
    ['新人任务', 5],
    ['入门任务', 5],
    ['新手', 3],
    ['新人', 3],
    ['入门', 2],
  ],
  weekly: [
    ['weekly digest', 6],
    ['weekly report', 6],
    ['weekly summary', 6],
    ['weekly', 4],
    ['digest', 3],
    ['本周周报', 6],
    ['周报', 4],
    ['周总结', 4],
    ['本周动态', 5],
    ['每周', 3],
  ],
};

interface KeywordMatch {
  route: IntentRoute;
  phrase: string;
  weight: number;
  start: number;
  end: number;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Find the first occurrence of a keyword phrase in a lowercase query. */
function findKeyword(
  query: string,
  phrase: string,
): { start: number; end: number } | null {
  if (/[a-z]/.test(phrase)) {
    const pattern = escapeRegExp(phrase).replace(/ /g, '\\s+');
    const match = new RegExp(`(?<![a-z0-9])${pattern}(?![a-z0-9])`).exec(query);
    if (!match) return null;
    return { start: match.index, end: match.index + match[0].length };
  }
  const start = query.indexOf(phrase);
  if (start < 0) return null;
  return { start, end: start + phrase.length };
}

/**
 * Route a bilingual natural language query to one of the 16 intents by
 * keyword scoring. Each matched keyword adds its weight to its route,
 * longer phrases weigh more, and when matched phrases overlap in the
 * query only the longest span counts. Confidence is the winning score
 * divided by the total score, rounded to 3 decimals. When nothing
 * matches, the route defaults to demo-overview with confidence 0.
 * The trace explains the decision in plain lines.
 */
export function routeIntent(query: string): RouteResult {
  const lower = query.toLowerCase();
  const found: KeywordMatch[] = [];
  for (const route of INTENT_ROUTES) {
    for (const [phrase, weight] of ROUTE_KEYWORDS[route]) {
      const span = findKeyword(lower, phrase);
      if (span) found.push({ route, phrase, weight, ...span });
    }
  }

  // Longest span wins when matches overlap, so a short keyword inside a
  // longer phrase (in the same route or another one) is not double counted.
  const byLength = [...found].sort(
    (x, y) =>
      y.end - y.start - (x.end - x.start) ||
      y.weight - x.weight ||
      INTENT_ROUTES.indexOf(x.route) - INTENT_ROUTES.indexOf(y.route),
  );
  const kept: KeywordMatch[] = [];
  for (const match of byLength) {
    const overlaps = kept.some(
      (other) => match.start < other.end && other.start < match.end,
    );
    if (!overlaps) kept.push(match);
  }

  const scores = new Map<IntentRoute, number>();
  const matchedByRoute = new Map<IntentRoute, KeywordMatch[]>();
  for (const match of kept) {
    scores.set(match.route, (scores.get(match.route) ?? 0) + match.weight);
    const list = matchedByRoute.get(match.route);
    if (list) list.push(match);
    else matchedByRoute.set(match.route, [match]);
  }
  for (const list of matchedByRoute.values()) {
    list.sort((x, y) => x.start - y.start || y.end - y.start - (x.end - x.start));
  }

  const ranked = INTENT_ROUTES.filter((route) => (scores.get(route) ?? 0) > 0).sort(
    (x, y) =>
      (scores.get(y) as number) - (scores.get(x) as number) ||
      INTENT_ROUTES.indexOf(x) - INTENT_ROUTES.indexOf(y),
  );

  if (ranked.length === 0) {
    return {
      route: 'demo-overview',
      confidence: 0,
      matched: [],
      also: [],
      trace: [
        'no keywords matched',
        'routed to demo-overview (confidence 0.000)',
      ],
    };
  }

  const winner = ranked[0] as IntentRoute;
  const total = ranked.reduce((sum, route) => sum + (scores.get(route) as number), 0);
  const confidence = round3((scores.get(winner) as number) / total);
  const matched = (matchedByRoute.get(winner) as KeywordMatch[]).map(
    (match) => match.phrase,
  );
  const trace = ranked.map((route) => {
    const phrases = (matchedByRoute.get(route) as KeywordMatch[])
      .map((match) => match.phrase)
      .join(', ');
    return `matched ${route}: ${phrases}`;
  });
  trace.push(`routed to ${winner} (confidence ${confidence.toFixed(3)})`);

  return {
    route: winner,
    confidence,
    matched,
    also: ranked.slice(1),
    trace,
  };
}
