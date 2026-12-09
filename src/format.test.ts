import assert from 'node:assert/strict';
import test from 'node:test';
import { formatCount, plural } from './format.js';

test('formatCount separates thousands and leaves small numbers alone', () => {
  assert.equal(formatCount(0), '0');
  assert.equal(formatCount(42), '42');
  assert.equal(formatCount(999), '999');
  assert.equal(formatCount(1000), '1,000');
  assert.equal(formatCount(1234567), '1,234,567');
});

test('plural returns the singular form only for exactly 1', () => {
  assert.equal(plural(0, 'day'), 'days');
  assert.equal(plural(1, 'day'), 'day');
  assert.equal(plural(2, 'day'), 'days');
  assert.equal(plural(1, 'item'), 'item');
  assert.equal(plural(1, 'change'), 'change');
  assert.equal(plural(2, 'change'), 'changes');
  assert.equal(plural(1, 'box', 'boxes'), 'box');
  assert.equal(plural(3, 'box', 'boxes'), 'boxes');
});
