// Shared number/word formatting for human-readable CLI output.
// JSON output keeps raw numbers; only the Markdown renderers use these,
// so a count of 12000 reads as 12,000 in a table but stays 12000 in --json.

/** Thousands-separated count, e.g. 12000 -> "12,000". Small numbers are unchanged. */
export function formatCount(n: number): string {
  return n.toLocaleString('en-US');
}

/** Singular/plural word for a count, e.g. plural(1, 'day') -> 'day', plural(3, 'day') -> 'days'. */
export function plural(n: number, singular: string, pluralForm?: string): string {
  return n === 1 ? singular : (pluralForm ?? `${singular}s`);
}
