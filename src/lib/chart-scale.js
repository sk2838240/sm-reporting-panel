// Axis-scaling helpers for the hand-rolled SVG charts, extracted from
// charts.jsx so they are unit-testable without rendering React.

/* Nice y-axis ticks: a rounded step (1/2/2.5/5 × 10^n) covering [min, max].
   The old chart padded min/max by 8% and cut them into 4 equal slices, so
   every tick label was an arbitrary number like 1,234.5678. */
export function niceScale(min, max, count = 4) {
  if (!(max > min)) {
    const c = min || 0;
    return { min: c - 1, max: c + 1, ticks: [c - 1, c, c + 1] };
  }
  const rawStep = (max - min) / count;
  const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const norm = rawStep / mag;
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10) * mag;
  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  const n = Math.max(1, Math.round((hi - lo) / step));
  // toPrecision(12) scrubs float accumulation (0.30000000000000004).
  const ticks = Array.from({ length: n + 1 }, (_, i) => Number((lo + i * step).toPrecision(12)));
  return { min: lo, max: hi, ticks };
}

// Compact tick labels: abbreviate large magnitudes (12.3K / 1.2M) so they can
// never overflow the left pad; everything else goes through the metric's own
// formatter, so % metrics keep their % on the axis. The locale is pinned on
// purpose: the dashboard is English, and an un-pinned Intl.NumberFormat would
// render "12,3T" or full digits depending on the viewer's OS settings.
export function tickLabel(v, valueFmt) {
  if (Math.abs(v) >= 10000) {
    return new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(v);
  }
  return valueFmt(v);
}