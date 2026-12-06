/**
 * Trend weight.
 *
 * Algorithm: an exponential moving average (alpha = 0.1 per calendar day) of the
 * scale-weight series after missing days have been filled by straight-line
 * interpolation between the neighbouring weigh-ins. Because of the interpolation
 * the trend of a gap day is only final once the next weigh-in exists, so always
 * recompute the series from the weigh-ins instead of appending to a stored one.
 *
 * Days after the latest weigh-in carry that weight forward (the trend keeps
 * drifting towards it); they are provisional until the next weigh-in arrives.
 *
 * Pure module: no dependencies, no DOM. Weights in lb, dates as 'YYYY-MM-DD'.
 */

/** EMA smoothing factor per calendar day. */
export const TREND_ALPHA = 0.1;

const DAY_MS = 86400000;

/** @param {string} date 'YYYY-MM-DD' @returns {number} whole days since the epoch */
export function dayNumber(date) {
  const [y, m, d] = date.split('-').map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / DAY_MS);
}

/** @param {number} n day number from dayNumber() @returns {string} 'YYYY-MM-DD' */
export function dayString(n) {
  return new Date(n * DAY_MS).toISOString().slice(0, 10);
}

/** @param {string} date @param {number} days @returns {string} */
export function addDays(date, days) {
  return dayString(dayNumber(date) + days);
}

/**
 * @typedef {{date: string, lb: number}} WeighIn
 * @typedef {{date: string, value: number}} TrendPoint
 */

/**
 * Compute the trend weight for every calendar day.
 *
 * @param {WeighIn[]} weighIns sorted ascending, at most one per day
 * @param {object} opts
 * @param {string} opts.endDate last day to return (inclusive)
 * @param {{date: string, value: number}} [opts.seed] "the trend on seed.date was
 *   value; continue from there". Output then starts the day after seed.date.
 *   Weigh-ins on or before seed.date are still used to interpolate across a gap
 *   that straddles the seed.
 * @param {number} [opts.initial] trend value assumed for the day before the
 *   first weigh-in (ignored when a seed is given). Defaults to the first
 *   weigh-in, which makes the first trend value equal to it.
 * @param {number} [opts.alpha] override TREND_ALPHA
 * @returns {TrendPoint[]} unrounded values, one per day
 */
export function computeTrend(weighIns, opts = {}) {
  const alpha = opts.alpha ?? TREND_ALPHA;
  const pts = (weighIns || [])
    .filter((w) => w && Number.isFinite(w.lb))
    .map((w) => ({ n: dayNumber(w.date), lb: w.lb }));
  const seed = opts.seed && Number.isFinite(opts.seed.value) ? opts.seed : null;
  if (!pts.length && !seed) return [];

  const start = seed ? dayNumber(seed.date) + 1 : pts[0].n;
  const lastKnown = pts.length ? pts[pts.length - 1].n : start - 1;
  const end = opts.endDate ? dayNumber(opts.endDate) : lastKnown;

  let trend;
  if (seed) trend = seed.value;
  else trend = Number.isFinite(opts.initial) ? opts.initial : pts[0].lb;

  const out = [];
  let k = 0; // index of the first weigh-in on or after the current day
  for (let n = start; n <= end; n++) {
    while (k < pts.length && pts[k].n < n) k++;
    const next = k < pts.length ? pts[k] : null;
    const prev = k > 0 ? pts[k - 1] : null;
    let weight = null;
    if (next && next.n === n) weight = next.lb;
    else if (prev && next) weight = prev.lb + ((next.lb - prev.lb) * (n - prev.n)) / (next.n - prev.n);
    else if (prev) weight = prev.lb; // after the latest weigh-in: carry it forward
    else if (next) weight = next.lb; // seeded, before the first weigh-in
    if (weight !== null) trend += alpha * (weight - trend);
    out.push({ date: dayString(n), value: trend });
  }
  return out;
}
