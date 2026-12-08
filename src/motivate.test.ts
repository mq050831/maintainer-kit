import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAINTAINER_TIPS,
  MOTIVATION_LINES,
  dayOfYear,
  mulberry32,
  randomMotivation,
  tipForDay,
} from './motivate.js';

test('motivation lines: at least 12, all non-empty, unique, under 140 chars', () => {
  assert.ok(MOTIVATION_LINES.length >= 12, `expected >= 12 lines, got ${MOTIVATION_LINES.length}`);
  for (const line of MOTIVATION_LINES) {
    assert.ok(line.trim().length > 0, 'line must be non-empty');
    assert.ok(line.length <= 140, `line over 140 chars: ${line}`);
  }
  assert.equal(new Set(MOTIVATION_LINES).size, MOTIVATION_LINES.length, 'lines must be unique');
});

test('maintainer tips: at least 8, all non-empty, unique, under 140 chars', () => {
  assert.ok(MAINTAINER_TIPS.length >= 8, `expected >= 8 tips, got ${MAINTAINER_TIPS.length}`);
  for (const tip of MAINTAINER_TIPS) {
    assert.ok(tip.trim().length > 0, 'tip must be non-empty');
    assert.ok(tip.length <= 140, `tip over 140 chars: ${tip}`);
  }
  assert.equal(new Set(MAINTAINER_TIPS).size, MAINTAINER_TIPS.length, 'tips must be unique');
});

test('randomMotivation is deterministic with a seed', () => {
  assert.equal(randomMotivation(42), randomMotivation(42));
  assert.equal(randomMotivation(0), randomMotivation(0));
  assert.equal(randomMotivation(123456), randomMotivation(123456));
  assert.ok(MOTIVATION_LINES.includes(randomMotivation(42)));
  assert.ok(MOTIVATION_LINES.includes(randomMotivation(7)));
});

test('randomMotivation without a seed returns a line from the list', () => {
  for (let i = 0; i < 10; i++) {
    assert.ok(MOTIVATION_LINES.includes(randomMotivation()));
  }
});

test('mulberry32: same seed gives the same sequence, different seeds differ', () => {
  const a = mulberry32(99);
  const b = mulberry32(99);
  assert.deepEqual([a(), a(), a()], [b(), b(), b()]);
  const c = mulberry32(100);
  assert.notEqual(c(), a());
  // Values stay in [0, 1).
  const r = mulberry32(1);
  for (let i = 0; i < 100; i++) {
    const v = r();
    assert.ok(v >= 0 && v < 1, `value out of range: ${v}`);
  }
});

test('dayOfYear: Jan 1 is 1, Dec 31 is 365 in a non-leap year', () => {
  assert.equal(dayOfYear(new Date('2026-01-01T00:00:00Z')), 1);
  assert.equal(dayOfYear(new Date('2026-12-31T23:59:59Z')), 365);
  assert.equal(dayOfYear(new Date('2026-06-15T12:00:00Z')), 166);
});

test('tipForDay is deterministic for the same date and rotates across days', () => {
  const day = new Date('2026-12-08T10:00:00Z');
  assert.equal(tipForDay(day), tipForDay(new Date('2026-12-08T23:00:00Z')));
  assert.ok(MAINTAINER_TIPS.includes(tipForDay(day)));
  const seen = new Set<string>();
  for (let d = 1; d <= 30; d++) {
    seen.add(tipForDay(new Date(`2026-01-${String(d).padStart(2, '0')}T00:00:00Z`)));
  }
  assert.ok(seen.size > 1, `expected rotation across days, got ${seen.size} distinct tip(s)`);
  // Rotation wraps: day 1 and day (1 + tips.length) give the same tip.
  assert.equal(tipForDay(new Date('2026-01-01T00:00:00Z')), tipForDay(new Date(`2026-01-${1 + MAINTAINER_TIPS.length}T00:00:00Z`)));
});

test('tipForDay defaults to today without throwing', () => {
  assert.ok(MAINTAINER_TIPS.includes(tipForDay()));
});
