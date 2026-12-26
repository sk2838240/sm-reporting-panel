// Unit tests for the comparison engine — the pure math behind every delta
// pill, trend card and custom-range aggregate on the client dashboard.
import { describe, it, expect } from 'vitest';
import { getValue, compare, momDelta, yoyDelta, trailingAvg, vsTarget, rangeAggregate } from './comparisons';

const rep = (period_start, metrics) => ({ period_start, metrics });

describe('getValue', () => {
  it('returns null for a missing report, key, empty string, null and non-numerics', () => {
    expect(getValue(null, 'x')).toBe(null);
    expect(getValue(rep('2025-01-01', {}), 'x')).toBe(null);
    expect(getValue(rep('2025-01-01', { x: '' }), 'x')).toBe(null);
    expect(getValue(rep('2025-01-01', { x: null }), 'x')).toBe(null);
    expect(getValue(rep('2025-01-01', { x: 'abc' }), 'x')).toBe(null);
  });
  it('coerces numeric strings and keeps a real 0 as data', () => {
    expect(getValue(rep('2025-01-01', { x: '42' }), 'x')).toBe(42);
    expect(getValue(rep('2025-01-01', { x: 0 }), 'x')).toBe(0);
  });
  it('reads platform buckets and never falls through to the flat map', () => {
    expect(getValue(rep('2025-01-01', { instagram: { x: 7 } }), 'x', 'instagram')).toBe(7);
    expect(getValue(rep('2025-01-01', { x: 7 }), 'x', 'instagram')).toBe(null);
  });
});

describe('compare', () => {
  it('propagates nulls without throwing', () => {
    expect(compare(null, 5, false).abs).toBe(null);
    expect(compare(5, null, false).good).toBe(null);
  });
  it('percent is null when the baseline is 0 (no division)', () => {
    const d = compare(5, 0, false);
    expect(d.abs).toBe(5);
    expect(d.pct).toBe(null);
  });
  it('lowerBetter flips the good direction', () => {
    expect(compare(3, 5, true).good).toBe(true);   // ranking dropped = better
    expect(compare(5, 3, true).good).toBe(false);
    expect(compare(5, 3, false).good).toBe(true);
  });
  it('a flat change has no direction', () => {
    expect(compare(4, 4, false).good).toBe(null);
  });
});

describe('momDelta', () => {
  const series = [rep('2025-01-01', { c: 100 }), rep('2025-02-01', { c: 150 })];
  it('compares against the previous month', () => {
    const d = momDelta(series, 1, 'c', null, false);
    expect(d.abs).toBe(50);
    expect(d.pct).toBe(50);
    expect(d.good).toBe(true);
  });
  it('the first month has no baseline', () => {
    expect(momDelta(series, 0, 'c', null, false).prev).toBe(null);
  });
});

describe('yoyDelta', () => {
  it('matches the same calendar month one year back, skipping neighbours', () => {
    const series = [rep('2024-03-01', { c: 10 }), rep('2025-02-01', { c: 99 }), rep('2025-03-01', { c: 20 })];
    const d = yoyDelta(series, 2, 'c', null, false);
    expect(d.prev).toBe(10); // March 2024 — NOT the February 2025 trap
    expect(d.abs).toBe(10);
  });
  it('with no prior-year report there is NO baseline (never falls back to MoM)', () => {
    const series = [rep('2025-01-01', { c: 10 }), rep('2025-02-01', { c: 20 })];
    const d = yoyDelta(series, 1, 'c', null, false);
    expect(d.prev).toBe(null);
    expect(d.cur).toBe(20);
  });
  it('cycle periods use the ±15-day anniversary window', () => {
    const series = [rep('2024-03-10', { c: 10 }), rep('2025-03-12', { c: 20 })];
    expect(yoyDelta(series, 1, 'c', null, false).prev).toBe(10);
  });
  it('a cycle period beyond the window gets no baseline', () => {
    const series = [rep('2024-01-05', { c: 10 }), rep('2025-03-12', { c: 20 })];
    expect(yoyDelta(series, 1, 'c', null, false).prev).toBe(null);
  });
});

describe('trailingAvg', () => {
  const series = [rep('2025-01-01', { c: 10 }), rep('2025-02-01', { c: '' }), rep('2025-03-01', { c: 20 })];
  it('averages the non-null values in the window', () => {
    expect(trailingAvg(series, 2, 'c', null, 3)).toBe(15);
  });
  it('a window of 1 is just the current value', () => {
    expect(trailingAvg(series, 2, 'c', null, 1)).toBe(20);
  });
  it('an all-null window returns null, not 0', () => {
    expect(trailingAvg(series, 1, 'c', null, 1)).toBe(null);
  });
  it('the window clamps at the start of the series', () => {
    expect(trailingAvg(series, 0, 'c', null, 6)).toBe(10);
  });
});

describe('vsTarget', () => {
  it('higher-is-better: progress percent, met flag and remaining', () => {
    const v = vsTarget(80, 100, false);
    expect(v.pct).toBe(80);
    expect(v.met).toBe(false);
    expect(v.remaining).toBe(20);
    expect(vsTarget(120, 100, false).met).toBe(true);
  });
  it('lower-is-better inverts the ratio and the met check', () => {
    const v = vsTarget(5, 8, true); // avg ranking 5 beats a target of 8
    expect(v.met).toBe(true);
    expect(v.pct).toBe(160);        // 8 / 5
    expect(v.remaining).toBe(-3);
  });
  it('null/NaN target or a zero denominator yields no percent', () => {
    expect(vsTarget(5, null, false)).toBe(null);
    expect(vsTarget(null, 5, false)).toBe(null);
    expect(vsTarget(5, 'abc', false)).toBe(null);
    expect(vsTarget(5, 0, false).pct).toBe(null);
    expect(vsTarget(0, 5, true).pct).toBe(null);
  });
});

describe('rangeAggregate', () => {
  const series = [rep('2025-01-01', { c: 10 }), rep('2025-02-01', { c: '' }), rep('2025-03-01', { c: 30 })];
  it('averages by default and sums on request, skipping nulls', () => {
    expect(rangeAggregate(series, 'c', null)).toBe(20);
    expect(rangeAggregate(series, 'c', null, 'sum')).toBe(40);
  });
  it('an empty (or all-null) selection returns null', () => {
    expect(rangeAggregate([], 'c', null)).toBe(null);
    expect(rangeAggregate([rep('2025-01-01', { c: '' })], 'c', null)).toBe(null);
  });
});