// Small SVG chart components (no chart library).

import { html, useRef, useState, useMemo, useLayoutEffect } from './h.js';

export function useWidth(initial = 320) {
  const ref = useRef(null);
  const [w, setW] = useState(initial);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => { const cw = el.clientWidth; if (cw && Math.abs(cw - w) > 0.5) setW(cw); };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

export function niceTicks(min, max, count = 5) {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return { lo: 0, hi: 1, ticks: [0, 1], step: 1 };
  if (min === max) { min -= 1; max += 1; }
  const raw = (max - min) / Math.max(1, count - 1);
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / mag;
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10) * mag;
  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = lo; v <= hi + step * 1e-6; v += step) ticks.push(Math.round(v * 1e6) / 1e6);
  return { lo, hi, ticks, step };
}

const pathOf = (pts) => pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join('');

/** Colour of the hollow square that marks a day on which a value was held rather than updated. */
export const HOLD_COLOR = '#a4503a';
/** A line point: a hollow circle, or a hollow square where `held` (the "Holding" marker of the legend). */
function Dot({ p, r, color, fill, width, held }) {
  if (held) { const h = r + 0.4; return html`<rect x=${p[0] - h} y=${p[1] - h} width=${2 * h} height=${2 * h} fill=${fill} stroke=${HOLD_COLOR} stroke-width=${width} />`; }
  return html`<circle cx=${p[0]} cy=${p[1]} r=${r} fill=${fill} stroke=${color} stroke-width=${width} />`;
}

/** Dashboard-card sparkline: line + hollow dots, optional shaded band [{low, high}]. squares[i] marks a held point. */
export function Sparkline({ values, band, color, bandColor, height = 50, dots = true, squares }) {
  const [ref, w] = useWidth(150);
  const vals = values.filter((v) => v != null);
  if (vals.length < 2) return html`<div ref=${ref} class="spark empty" style=${`height:${height}px`}></div>`;
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (band) {
    for (const b of band) { if (b) { lo = Math.min(lo, b.low); hi = Math.max(hi, b.high); } }
    // a range reads as a calm ribbon, not a wall: leave generous head-room around it
    const extra = Math.max(0, 330 - (hi - lo)) / 2; lo -= extra; hi += extra;
  }
  if (hi - lo < 1e-9) { hi += 1; lo -= 1; }
  const padX = 6, padY = 7;
  const x = (i) => padX + (i * (w - 2 * padX)) / (values.length - 1);
  const y = (v) => padY + (1 - (v - lo) / (hi - lo)) * (height - 2 * padY);
  const pts = values.map((v, i) => (v == null ? null : [x(i), y(v), i])).filter(Boolean);
  let bandPath = null;
  if (band) {
    const up = band.map((b, i) => [x(i), y(b.high)]);
    const dn = band.map((b, i) => [x(i), y(b.low)]).reverse();
    bandPath = pathOf(up.concat(dn)) + 'Z';
  }
  return html`<div ref=${ref} class="spark">
    <svg width=${w} height=${height}>
      ${bandPath && html`<path d=${bandPath} fill=${bandColor} />`}
      <path d=${pathOf(pts)} fill="none" stroke=${color} stroke-width="2" stroke-linejoin="round" stroke-linecap="round" />
      ${dots && pts.map((p) => html`<${Dot} p=${p} r=${3.1} color=${color} fill="var(--card)" width=${1.8} held=${!!(squares && squares[p[2]])} />`)}
    </svg></div>`;
}

/** Tiny filled area used in the "changes" tables. */
export function MiniArea({ values, color, width = 49, height = 17 }) {
  const vals = values.filter((v) => v != null);
  if (vals.length < 2) return html`<svg width=${width} height=${height}></svg>`;
  const lo = Math.min(...vals), hi = Math.max(...vals), span = hi - lo || 1;
  const pts = vals.map((v, i) => [(i * width) / (vals.length - 1), 2 + (1 - (v - lo) / span) * (height - 4)]);
  return html`<svg width=${width} height=${height} class="miniarea">
    <path d=${pathOf(pts) + `L${width},${height}L0,${height}Z`} fill=${color} opacity="0.28" />
    <path d=${pathOf(pts)} fill="none" stroke=${color} stroke-width="1.4" />
  </svg>`;
}

/**
 * Detail line chart.
 * series: [{ values: (number|null)[], color, width, dots, squares, lead, leadSquare }]  — all aligned to `labels` (one slot
 *   per x position); squares[i] draws that point as the hollow "Holding" square instead of a dot, leadSquare does the
 *   same for the lead point (the previous period's value, half visible at the left edge)
 * band: [{low, high}|null]   xLabels: [{i, text}]   onScrub(i|null)
 */
export function LineChart({ series, band, bandColor, bandLead, xLabels = [], height = 404, fmtY = (v) => String(v), onScrub, n, tickCount = 5, expand = 0 }) {
  const [ref, w] = useWidth(360);
  const [scrub, setScrub] = useState(null);
  const clip = useMemo(() => 'lc' + Math.random().toString(36).slice(2, 8), []);
  const count = n ?? Math.max(...series.map((s) => s.values.length));
  let lo = Infinity, hi = -Infinity;
  for (const s of series) for (const v of s.values) if (v != null) { if (v < lo) lo = v; if (v > hi) hi = v; }
  if (band) for (const b of band) if (b) { if (b.low < lo) lo = b.low; if (b.high > hi) hi = b.high; }
  if (!Number.isFinite(lo)) return html`<div ref=${ref} class="chart-empty" style=${`height:${height}px`}>No data yet</div>`;
  const pad = (hi - lo) * (0.08 + expand) || 1;
  const t = niceTicks(lo - pad, hi + pad, tickCount);
  const right = 41, left = 0, top = 10, bottom = 34;
  const pw = w - left - right, ph = height - top - bottom;
  // Each point sits mid-way in its day slot; the last slot ends at the right edge of the plot and a
  // sliver of the previous period shows on the left, so short ranges visibly continue off-screen.
  const step = pw / (count + 0.2);
  // grid lines stop short of the widest axis label
  const gridEnd = Math.max(0, Math.min(left + pw, w - 18 - 8.4 * Math.max(...t.ticks.map((v) => fmtY(v).length))));
  const x = (i) => left + pw - step * (count - 1 - i + 0.5);
  const y = (v) => top + (1 - (v - t.lo) / (t.hi - t.lo)) * ph;
  const linePts = (vals, lead) => { const out = []; if (lead != null) out.push([x(-1), y(lead), -1]); vals.forEach((v, i) => { if (v != null) out.push([x(i), y(v), i]); }); return out; };
  let bandPath = null;
  if (band) {
    const idx = band.map((b, i) => (b ? i : -1)).filter((i) => i >= 0);
    const up = idx.map((i) => [x(i), y(band[i].high)]), dn = idx.map((i) => [x(i), y(band[i].low)]);
    if (bandLead && idx[0] === 0) { up.unshift([x(-1), y(bandLead.high)]); dn.unshift([x(-1), y(bandLead.low)]); }
    if (up.length > 1) bandPath = pathOf(up.concat(dn.reverse())) + 'Z';
  }
  const move = (ev) => {
    const rect = ev.currentTarget.getBoundingClientRect();
    const px = (ev.touches ? ev.touches[0].clientX : ev.clientX) - rect.left;
    const i = Math.max(0, Math.min(count - 1, Math.round(count - 1.5 - (left + pw - px) / step + 1)));
    setScrub(i); onScrub && onScrub(i);
  };
  const end = () => { setScrub(null); onScrub && onScrub(null); };
  return html`<div ref=${ref} class="linechart">
    <svg width=${w} height=${height} onPointerDown=${move} onPointerMove=${(e) => (e.buttons || e.pointerType === 'touch') && move(e)} onPointerUp=${end} onPointerLeave=${end} onPointerCancel=${end} style="touch-action:pan-y">
      <defs><clipPath id=${clip}><rect x="0" y="0" width=${Math.max(0, left + pw + 5)} height=${height} /></clipPath></defs>
      ${t.ticks.map((v) => html`<g><line x1="0" x2=${gridEnd} y1=${y(v)} y2=${y(v)} class="grid" /><text x=${w - 9} y=${y(v) + 5} class="ytick" text-anchor="end">${fmtY(v)}</text></g>`)}
      ${bandPath && html`<path d=${bandPath} fill=${bandColor} clip-path=${`url(#${clip})`} />`}
      ${series.map((s) => { const pts = linePts(s.values, s.lead); return html`<g clip-path=${`url(#${clip})`}>
        <path d=${pathOf(pts)} fill="none" stroke=${s.color} stroke-width=${s.width || 2} stroke-linejoin="round" stroke-linecap="round" />
        ${s.dots && pts.map((p) => html`<${Dot} p=${p} r=${3.3} color=${s.color} fill="var(--bg-raised)" width=${2} held=${p[2] < 0 ? !!s.leadSquare : !!(s.squares && s.squares[p[2]])} />`)}
      </g>`; })}
      <line x1="0" x2=${gridEnd} y1=${top + ph} y2=${top + ph} class="axis" />
      ${xLabels.map((l) => html`<g><line x1=${x(l.i)} x2=${x(l.i)} y1=${top + ph} y2=${top + ph + 4} class="axis" /><text x=${x(l.i)} y=${top + ph + 22.5} class="xtick" text-anchor="middle">${l.text}</text></g>`)}
      ${scrub != null && html`<line x1=${x(scrub)} x2=${x(scrub)} y1=${top} y2=${top + ph} class="scrub" />`}
      ${scrub != null && series.map((s) => (s.values[scrub] != null ? html`<circle cx=${x(scrub)} cy=${y(s.values[scrub])} r="4.5" fill=${s.color} />` : null))}
    </svg></div>`;
}

/** Bars with an optional dotted reference line (Energy Balance card + detail). */
export function BarLine({ bars, line, barColor, lineColor, height = 86, gap = 0.3, labels, dim }) {
  const [ref, w] = useWidth(150);
  const all = bars.concat(line || []).filter((v) => v != null);
  const hi = Math.max(1, ...all) * 1.04;
  const n = bars.length;
  const lab = labels ? 18 : 0;
  const bw = w / n;
  const y = (v) => (1 - v / hi) * (height - lab - 2) + 2;
  const linePts = line ? line.map((v, i) => (v == null ? null : [bw * i + bw / 2, y(v)])).filter(Boolean) : null;
  if (linePts && linePts.length) { linePts.unshift([0, linePts[0][1]]); linePts.push([w, linePts[linePts.length - 1][1]]); }
  return html`<div ref=${ref} class="barline">
    <svg width=${w} height=${height}>
      ${bars.map((v, i) => (v == null ? null : html`<rect x=${bw * i + (bw * gap) / 2} y=${y(v)} width=${bw * (1 - gap)} height=${Math.max(0, height - lab - y(v))} fill=${barColor} opacity=${dim && dim[i] ? 0.45 : 1} />`))}
      ${linePts && linePts.length > 1 && html`<path d=${pathOf(linePts)} fill="none" stroke=${lineColor} stroke-width="2" stroke-dasharray="2.5 4" stroke-linecap="round" />`}
      ${labels && labels.map((t, i) => html`<text x=${bw * i + bw / 2} y=${height - 3} class="xtick" text-anchor="middle">${t}</text>`)}
    </svg></div>`;
}

/** Stacked macro bars (kcal from carbs / fat / protein). */
export function MacroStack({ days, height = 86, gap = 0.28, labels }) {
  const [ref, w] = useWidth(150);
  const tot = days.map((d) => (d ? 4 * (d.carbs || 0) + 9 * (d.fat || 0) + 4 * (d.protein || 0) : 0));
  const hi = Math.max(1, ...tot);
  const lab = labels ? 18 : 0;
  const bw = w / days.length;
  const H = height - lab;
  return html`<div ref=${ref} class="barline">
    <svg width=${w} height=${height}>
      ${days.map((d, i) => {
        if (!d) return null;
        const parts = [[4 * (d.carbs || 0), 'var(--carbs)'], [9 * (d.fat || 0), 'var(--fat)'], [4 * (d.protein || 0), 'var(--protein)']];
        let yy = H;
        return parts.map(([v, c]) => { const h = (v / hi) * (H - 2); yy -= h; return html`<rect x=${bw * i + (bw * gap) / 2} y=${yy} width=${bw * (1 - gap)} height=${Math.max(0, h)} fill=${c} />`; });
      })}
      ${labels && labels.map((t, i) => html`<text x=${bw * i + bw / 2} y=${height - 3} class="xtick" text-anchor="middle">${t}</text>`)}
    </svg></div>`;
}

export function ProgressBar({ value, max, color, height = 8, marker }) {
  const f = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;
  return html`<div class="pbar" style=${`height:${height}px`}>
    <div class="pbar-fill" style=${`width:${f * 100}%;background:${color}`}></div>
    ${marker != null && html`<div class="pbar-marker" style=${`left:${Math.max(0, Math.min(1, marker)) * 100}%`}></div>`}
  </div>`;
}

/** Circular progress ring. */
export function Ring({ size, stroke, fraction, color, track = 'var(--ring-track)', start = -90, children }) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const f = Math.max(0, Math.min(1, fraction || 0));
  return html`<svg width=${size} height=${size} class="ring">
    <circle cx=${size / 2} cy=${size / 2} r=${r} fill="none" stroke=${track} stroke-width=${stroke} />
    <circle cx=${size / 2} cy=${size / 2} r=${r} fill="none" stroke=${color} stroke-width=${stroke} stroke-linecap="round"
      stroke-dasharray=${`${c * f} ${c}`} transform=${`rotate(${start} ${size / 2} ${size / 2})`} />
    ${children}
  </svg>`;
}
