// Unit tests for the chart axis helpers (src/lib/chart-scale.js).
import { describe, it, expect } from 'vitest';
import { niceScale, tickLabel } from './chart-scale';

const isRoundStep = (step) => {
  if (!(step > 0)) return false;
  const mag = 10 ** Math.floor(Math.log10(step));
  const norm = step / mag;
  return [1, 2, 2.5, 5, 10].some((m) => Math.abs(norm - m) < 1e-9);
};

describe('niceScale', () => {
  it('produces round tick steps', () => {
    const s = niceScale(0, 4321);
    expect(isRoundStep(s.ticks[1] - s.ticks[0])).toBe(true);
    expect(s.ticks).toEqual([0, 2000, 4000, 6000]);
  });
  it('covers the full data range', () => {
    const s = niceScale(120, 980);
    expect(s.min).toBeLessThanOrEqual(120);
    expect(s.max).toBeGreaterThanOrEqual(980);
    expect(s.ticks.every((t) => Number.isFinite(t))).toBe(true);
  });
  it('handles a flat series (min === max)', () => {
    const s = niceScale(50, 50);
    expect(s.min).toBeLessThan(50);
    expect(s.max).toBeGreaterThan(50);
    expect(s.ticks).toContain(50);
  });
  it('handles a negative range', () => {
    const s = niceScale(-30, 10);
    expect(s.min).toBeLessThanOrEqual(-30);
    expect(s.max).toBeGreaterThanOrEqual(10);
    expect(s.ticks).toContain(0);
  });
  it('never emits float-noise tick values', () => {
    const s = niceScale(0.1, 0.9);
    expect(s.ticks.every((t) => String(t).length < 15)).toBe(true);
  });
});

describe('tickLabel', () => {
  const fmt = (v) => `${Math.round(v)}`;
  it('abbreviates large magnitudes (pinned en-US)', () => {
    expect(tickLabel(12300, fmt)).toBe('12.3K');
    expect(tickLabel(1200000, fmt)).toBe('1.2M');
  });
  it('uses the metric formatter below the threshold', () => {
    expect(tickLabel(999, fmt)).toBe('999');
    const pct = (v) => `${v.toFixed(1)}%`;
    expect(tickLabel(42.5, pct)).toBe('42.5%');
  });
});