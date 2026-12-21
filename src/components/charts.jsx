import { useState, useRef, useId, useLayoutEffect } from 'react';
import { StickyNote } from 'lucide-react';
import { fmtRaw } from '../lib/format';

/* Nice y-axis ticks: a rounded step (1/2/2.5/5 × 10^n) covering [min, max].
   The old chart padded min/max by 8% and cut them into 4 equal slices, so
   every tick label was an arbitrary number like 1,234.5678. */
function niceScale(min, max, count = 4) {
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
// formatter, so % metrics keep their % on the axis.
function tickLabel(v, valueFmt) {
  if (Math.abs(v) >= 10000) {
    return new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(v);
  }
  return valueFmt(v);
}

/* TrendChart: responsive SVG line chart with optional trailing-average, target
   overlays, and annotation markers pinned to specific periods.
   data: [{ label, shortLabel, value, periodStart }] (value may be null for gaps)
   trailing: number[] aligned with data (rolling avg), optional
   target: number, optional (horizontal dashed line)
   annotations: [{ period_start, note }] keyed by period, optional

   The SVG renders at its MEASURED pixel size (ResizeObserver + 1:1 viewBox).
   The old fixed 640-unit viewBox with preserveAspectRatio='none' stretched
   every chart by an amount that depended on screen width: axis text squashed,
   data dots turned into ellipses, stroke weights distorted. Measuring instead
   makes charts look identical at every width and keeps text crisp. */
export function TrendChart({ data, color = '#6366f1', target = null, trailing = null, annotations = null, height = 240, valueFmt = fmtRaw, ariaLabel = 'Trend chart' }) {
  const [hover, setHover] = useState(null);
  const [hoverAnn, setHoverAnn] = useState(null);
  const wrapRef = useRef(null);
  const [width, setWidth] = useState(0);
  // Must be unique per rendered chart. Deriving it from the colour alone gave
  // every chart sharing an accent the same <linearGradient id>, so the browser
  // resolved each url(#...) reference to the first match in the document.
  // useId() is stable across renders, so the gradient is not regenerated.
  const gid = 'grad-' + useId().replace(/:/g, '');

  // Measure before paint so the first frame is already 1:1 — no distorted
  // flash while the observer warms up. The wrapper renders in every state
  // (including the empty ones below), so the ref is always attached.
  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    setWidth(Math.round(el.getBoundingClientRect().width));
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) setWidth(Math.round(entry.contentRect.width));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const W = width || 640; // fallback for a hidden / zero-width container
  const H = height;

  const vals = [];
  if (data) data.forEach((d) => { if (d.value !== null && d.value !== undefined) vals.push(d.value); });
  if (trailing) trailing.forEach((v) => { if (v !== null && v !== undefined) vals.push(v); });
  if (target !== null && target !== undefined) vals.push(target);
  const empty = !vals.length;

  const scale = empty ? null : niceScale(Math.min(...vals), Math.max(...vals));
  const pad = { r: 14, t: 16, b: 26 };
  // Left pad sized to the longest tick label, clamped, so nothing clips.
  pad.l = empty ? 46 : Math.max(36, Math.min(76, ...scale.ticks.map((t) => tickLabel(t, valueFmt).length * 6.4 + 12)));
  const innerW = W - pad.l - pad.r;
  const innerH = H - pad.t - pad.b;
  const min = scale ? scale.min : 0;
  const max = scale ? scale.max : 1;

  const xFor = (i) => !data || !data.length ? pad.l + innerW / 2 : (data.length === 1 ? pad.l + innerW / 2 : pad.l + (i / (data.length - 1)) * innerW);
  const yFor = (v) => pad.t + innerH - ((v - min) / (max - min)) * innerH;

  const segments = [];
  let cur = [];
  (data || []).forEach((d, i) => {
    if (d.value === null || d.value === undefined) {
      if (cur.length) segments.push(cur);
      cur = [];
    } else {
      cur.push({ x: xFor(i), y: yFor(d.value), i, v: d.value });
    }
  });
  if (cur.length) segments.push(cur);
  const linePath = segments.map((seg) => 'M ' + seg.map((p) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' L ')).join(' ');
  const areaPath = segments.map((seg) => {
    const top = seg.map((p) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' L ');
    return `M ${seg[0].x.toFixed(1)} ${(pad.t + innerH).toFixed(1)} L ${top} L ${seg[seg.length - 1].x.toFixed(1)} ${(pad.t + innerH).toFixed(1)} Z`;
  }).join(' ');

  const labelStep = data && data.length > 8 ? Math.ceil(data.length / 7) : 1;

  const locate = (clientX) => {
    if (!data || !data.length || !wrapRef.current) return;
    const rect = wrapRef.current.getBoundingClientRect();
    if (!rect.width) return;
    const xRel = ((clientX - rect.left) / rect.width) * W;
    let best = 0, bestDiff = Infinity;
    data.forEach((_, i) => { const d = Math.abs(xFor(i) - xRel); if (d < bestDiff) { bestDiff = d; best = i; } });
    setHover(best);
  };
  // Touch clients get the same crosshair + tooltip as mouse — before this,
  // phone users could never see a month's value.
  const onMove = (e) => locate(e.clientX);

  // Annotation markers: map period_start -> note
  const annMap = {};
  if (annotations) annotations.forEach((a) => { annMap[a.period_start] = a.note; });

  return (
    <div className='relative w-full' ref={wrapRef}
      onMouseMove={onMove}
      onTouchStart={onMove}
      onTouchMove={onMove}
      onMouseLeave={() => { setHover(null); setHoverAnn(null); }}>
      {empty ? (
        <div className='flex items-center justify-center text-sm text-slate-400 dark:text-slate-500' style={{ height }}>
          {data && data.length ? 'No numeric data yet.' : 'No trend data yet.'}
        </div>
      ) : (
        // width/height attributes equal the viewBox: rendered 1:1, no scaling,
        // no preserveAspectRatio games.
        <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} className='block' role='img' aria-label={ariaLabel}>
          <defs>
            <linearGradient id={gid} x1='0' y1='0' x2='0' y2='1'>
              <stop offset='0%' stopColor={color} stopOpacity='0.22' />
              <stop offset='100%' stopColor={color} stopOpacity='0' />
            </linearGradient>
          </defs>

          {scale.ticks.map((t, i) => (
            <g key={i}>
              <line x1={pad.l} y1={yFor(t)} x2={W - pad.r} y2={yFor(t)} stroke='#f1f5f9' strokeWidth='1' className='dark:stroke-slate-700' />
              <text x={pad.l - 8} y={yFor(t) + 3} textAnchor='end' fontSize='10' fill='#94a3b8' className='dark:fill-slate-500'>{tickLabel(t, valueFmt)}</text>
            </g>
          ))}

          {target !== null && target !== undefined && (
            <g>
              <line x1={pad.l} y1={yFor(target)} x2={W - pad.r} y2={yFor(target)} stroke='#f43f5e' strokeWidth='1.5' strokeDasharray='5 4' opacity='0.8' />
              {/* Caption sits at the LEFT end: the old right-end placement
                  collided with annotation flags along the top edge. Clamped
                  below the chart's top edge when the target line is high. */}
              <text x={pad.l + 4} y={Math.max(yFor(target) - 5, 9)} textAnchor='start' fontSize='9' fill='#f43f5e' fontWeight='700'>TARGET {valueFmt(target)}</text>
            </g>
          )}

          {areaPath && <path d={areaPath} fill={`url(#${gid})`} />}
          {trailing && segments.length > 0 && (
            <polyline fill='none' stroke={color} strokeOpacity='0.5' strokeWidth='1.5' strokeDasharray='4 3'
              points={data.map((d, i) => { const tv = trailing[i]; if (tv === null || tv === undefined) return null; return `${xFor(i).toFixed(1)},${yFor(tv).toFixed(1)}`; }).filter(Boolean).join(' ')} />
          )}
          {linePath && <path d={linePath} fill='none' stroke={color} strokeWidth='2.5' strokeLinejoin='round' strokeLinecap='round' />}

          {/* Isolated points (a one-month series, or an island between gaps)
              carry their value as a label — a lone "M x y" path draws nothing. */}
          {segments.filter((s) => s.length === 1).map((s) => {
            const p = s[0];
            return <text key={'solo' + p.i} x={p.x} y={Math.max(p.y - 9, 10)} textAnchor='middle' fontSize='10' fontWeight='700' fill={color}>{valueFmt(p.v)}</text>;
          })}

          {/* Annotation markers: small flag icons at the top of the chart */}
          {data.map((d, i) => {
            if (!annMap[d.periodStart]) return null;
            const x = xFor(i);
            return (
              <g key={'ann' + i} onMouseEnter={() => setHoverAnn(i)} onMouseLeave={() => setHoverAnn(null)} onTouchStart={() => setHoverAnn(i)} style={{ cursor: 'pointer' }}>
                <line x1={x} y1={pad.t} x2={x} y2={pad.t + innerH} stroke='#f59e0b' strokeWidth='1' strokeDasharray='2 3' opacity='0.4' />
                <circle cx={x} cy={pad.t + 2} r='4.5' fill='#f59e0b' stroke='#fff' strokeWidth='1.5' className='dark:stroke-slate-800' />
                <text x={x} y={pad.t + 5} textAnchor='middle' fontSize='7' fill='#fff' fontWeight='700'>!</text>
              </g>
            );
          })}

          {data.map((d, i) => d.value === null || d.value === undefined ? null : (
            <circle key={i} cx={xFor(i)} cy={yFor(d.value)} r={hover === i ? 4.5 : 3} fill='#fff' stroke={color} strokeWidth='2' className='dark:fill-slate-800' />
          ))}

          {data.map((d, i) => {
            if (i % labelStep !== 0) return null;
            const text = d.shortLabel || d.label || '';
            const lx = xFor(i);
            const half = text.length * 3.1;
            // Edge labels flip their anchor so the first/last month never
            // clips against the SVG bounds.
            const anchor = lx - half < 0 ? 'start' : (lx + half > W ? 'end' : 'middle');
            return <text key={'l' + i} x={lx} y={H - 8} textAnchor={anchor} fontSize='10' fill='#94a3b8' className='dark:fill-slate-500'>{text}</text>;
          })}

          {hover !== null && data[hover] && data[hover].value !== null && data[hover].value !== undefined && (
            <line x1={xFor(hover)} y1={pad.t} x2={xFor(hover)} y2={pad.t + innerH} stroke={color} strokeWidth='1' strokeDasharray='3 3' opacity='0.4' />
          )}
        </svg>
      )}

      {/* Hover tooltip for data point */}
      {hover !== null && data && data[hover] && (
        <div className='pointer-events-none absolute -translate-x-1/2 rounded-lg bg-slate-900 text-white text-xs px-2.5 py-1.5 shadow-lg whitespace-nowrap z-10'
          style={{ left: `${(xFor(hover) / W) * 100}%`, top: 6 }}>
          <div className='font-semibold'>{data[hover].label}</div>
          <div>{valueFmt(data[hover].value)}{trailing && trailing[hover] !== null && trailing[hover] !== undefined ? `  ·  avg ${valueFmt(trailing[hover])}` : ''}</div>
        </div>
      )}

      {/* Annotation tooltip */}
      {hoverAnn !== null && data && data[hoverAnn] && annMap[data[hoverAnn].periodStart] && (
        <div className='pointer-events-none absolute -translate-x-1/2 rounded-lg bg-amber-500 text-white text-xs px-2.5 py-1.5 shadow-lg z-10 max-w-[200px]'
          style={{ left: `${(xFor(hoverAnn) / W) * 100}%`, top: 16 }}>
          <div className='font-semibold flex items-center gap-1'><StickyNote className='w-3 h-3 shrink-0' /> {data[hoverAnn].label}</div>
          <div className='mt-0.5'>{annMap[data[hoverAnn].periodStart]}</div>
        </div>
      )}
    </div>
  );
}

/* ComparisonBars: this-period vs previous-period bars for a metric card.
   The bars print their values and carry real period labels (month names or
   range names passed by the caller) — the old version drew two unlabelled,
   value-less "Last"/"This" bars that added shape without adding data. A
   hairline baseline anchors them; bar width scales with the column instead of
   a fixed w-7 floating in whitespace. */
export function ComparisonBars({ current, previous, color = '#6366f1', height = 64, prevLabel = 'Last', curLabel = 'This', valueFmt = fmtRaw }) {
  const cur = current === null || current === undefined ? null : Number(current);
  const prev = previous === null || previous === undefined ? null : Number(previous);
  const ok = (v) => v !== null && !isNaN(v);
  const max = Math.max(Math.abs(ok(cur) ? cur : 0), Math.abs(ok(prev) ? prev : 0), 1);
  const bars = [
    { label: prevLabel, v: prev, dim: true },
    { label: curLabel, v: cur, dim: false },
  ];
  const barH = Math.max(height - 34, 16); // value row + baseline + label row
  return (
    <div className='flex items-end gap-3' style={{ height }}>
      {bars.map((b) => (
        <div key={b.label} className='flex-1 min-w-0 flex flex-col items-center justify-end'>
          <span className='text-[10px] font-semibold text-slate-600 dark:text-slate-300 tabular-nums truncate max-w-full mb-0.5'>
            {ok(b.v) ? valueFmt(b.v) : '—'}
          </span>
          <div className='w-full flex items-end justify-center border-b border-slate-200 dark:border-slate-700' style={{ height: barH }}>
            <div className='rounded-t-md w-full max-w-10 transition-all' style={{ height: ok(b.v) ? `${Math.max((Math.abs(b.v) / max) * 100, 3)}%` : 0, minHeight: ok(b.v) ? 4 : 0, backgroundColor: b.dim ? color + '55' : color }} />
          </div>
          <span className='text-[10px] font-semibold text-slate-400 dark:text-slate-500 truncate max-w-full mt-1'>{b.label}</span>
        </div>
      ))}
    </div>
  );
}