// Easter eggs: warm one-liners for maintainers and a daily tip.
// Pure functions, no network, no dependencies. All lines are original,
// kept under 140 characters, and free of "change the world" clichés.

/** Warm, maintainer-themed one-liners. */
export const MOTIVATION_LINES: string[] = [
  'Somewhere, a stranger\'s weekend project just worked because you fixed that bug.',
  'Good maintainers don\'t write perfect code — they answer the next question kindly.',
  'Your changelog is a love letter to everyone who updates without fear.',
  'Every issue you close is a small door you opened for someone else.',
  'The best release notes read like a thank-you card, not a police report.',
  'Nobody remembers a perfect release. Everybody remembers a maintainer who replied.',
  'You triaged it, labeled it, and left a kind note. That is the whole job, done well.',
  'A quiet repo with a cared-for README is worth ten loud ones.',
  'Saying "not now" to a feature is also maintenance — and it keeps the project alive.',
  'The contributor who fixed a typo today might fix your architecture tomorrow.',
  'Merge conflicts are just two people caring about the same file at the same time.',
  'Ship the small fix. The person waiting on it has already waited long enough.',
  'Your issue templates are doing invisible customer service right now.',
  'A maintainer\'s superpower is not speed — it is showing up again next week.',
];

/** Short, genuinely useful maintainer tips. */
export const MAINTAINER_TIPS: string[] = [
  'Label new issues within a day: unlabeled issues are invisible to your future self.',
  'Write release notes for the person upgrading at midnight, not for the git log.',
  'Close with a reason, not just a click — a one-line explanation prevents the same issue twice.',
  'Say no to a feature with a clear alternative; a kind "not now" beats a silent stall.',
  'Pin a "how to contribute" note to the top of your issues so first-timers don\'t have to guess.',
  'Review the smallest PR first: quick merges keep contributors coming back.',
  'When a bug report lacks steps to reproduce, ask for exactly one thing — the smallest repro.',
  'Tag a release the same day you merge the last fix, while the context is still warm.',
  'Thank contributors by name in release notes; it costs one line and buys real loyalty.',
  'Keep a short list of "good first issues" fresh — stale ones teach newcomers the project is abandoned.',
];

/**
 * Mulberry32 PRNG, implemented inline (no dependencies). Returns a
 * function yielding floats in [0, 1). The same seed always yields the
 * same sequence.
 */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A motivation line. With a numeric seed the result is deterministic
 * (same seed → same line); without one it is random.
 */
export function randomMotivation(seed?: number): string {
  if (seed === undefined) {
    return MOTIVATION_LINES[Math.floor(Math.random() * MOTIVATION_LINES.length)];
  }
  const rand = mulberry32(seed);
  return MOTIVATION_LINES[Math.floor(rand() * MOTIVATION_LINES.length)];
}

/** Day of the year, 1-based, computed in UTC so the rotation is the
 *  same regardless of the machine's local time zone. */
export function dayOfYear(date: Date): number {
  const start = Date.UTC(date.getUTCFullYear(), 0, 1);
  const day = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  return Math.floor((day - start) / (24 * 60 * 60 * 1000)) + 1;
}

/**
 * The maintainer tip for a given day: a deterministic rotation through
 * MAINTAINER_TIPS by day of year. Defaults to today.
 */
export function tipForDay(date: Date = new Date()): string {
  return MAINTAINER_TIPS[(dayOfYear(date) - 1) % MAINTAINER_TIPS.length];
}
