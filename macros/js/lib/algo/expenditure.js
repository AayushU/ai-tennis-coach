/**
 * Expenditure (TDEE) estimate from daily intake and trend weight.
 *
 * A causal approximation fitted to a real export; see the constants below.
 *
 *   raw(j)  = kcal(j) - KCAL_PER_LB * (trend(j+1) - trend(j))     for a logged day j
 *   fast(d) = fast(d-1) + FAST_ALPHA * (raw(d-1) - fast(d-1))
 *   slow(d) = slow(d-1) + SLOW_ALPHA * (raw(d-1) - slow(d-1))
 *   E(d)    = E(d-1) + c * [ GAIN * (fast - E) + (fast < E ? DOWN_GAIN * min(0, slow - E) : 0) ]
 *   c       = (logged days among d-7..d-1) / 7, and 0 when fewer than MIN_LOGGED_DAYS
 *
 * So the value for day d uses intake up to d-1 and trend up to d; the day's own
 * intake never matters, which is why a partially logged "today" is harmless.
 * On a day whose previous day was not logged, fast and slow relax towards E.
 * With fewer than 3 logged days in the previous 7 the estimate is frozen.
 *
 * The trend of a day is only known once a weigh-in exists on or after it (the
 * gap up to it is then filled in). Until then the caller passes trend = null and
 * the day waits: no raw value is formed, fast and slow are left alone and E is
 * carried over unchanged. Without this the estimate would quietly slide towards
 * the intake, as if the weight were known to be constant. Since the series is
 * always computed afresh, the waiting days are caught up, with all their logged
 * food, as soon as the next weigh-in arrives.
 *
 * Pure module: no dependencies, no DOM. Weights in lb, dates as 'YYYY-MM-DD'.
 */

/** Energy attributed to one lb of trend-weight change (fitted, not 3500). */
export const KCAL_PER_LB = 3000;
/** Smoothing factor of the short-term raw-expenditure average. */
export const FAST_ALPHA = 0.15;
/** Smoothing factor of the long-term raw-expenditure average. */
export const SLOW_ALPHA = 0.08;
/** Fraction of the gap to the short-term average closed per day. */
export const GAIN = 0.0237;
/** Extra pull applied only while the estimate is falling. */
export const DOWN_GAIN = 0.03;
/** Days looked back when counting logged days. */
export const LOGGED_WINDOW = 7;
/** Logged days needed in that window before the estimate moves. */
export const MIN_LOGGED_DAYS = 3;

/** Flux range (a guess, not fitted): half-width per kcal of raw-estimate spread. */
export const FLUX_SPREAD_FACTOR = 0.11;
/** Flux range: raw estimates used for the spread. */
export const FLUX_WINDOW = 14;
/** Flux range: half-width limits and the width used before there is data. */
export const FLUX_MIN = 20;
export const FLUX_MAX = 150;
export const FLUX_DEFAULT = 60;
/** Flux range: how far the band leans towards the short-term average. */
export const FLUX_SKEW = 0.05;

/**
 * @typedef {{date: string, kcal: (number|null), trend: (number|null)}} ExpenditureDay
 *   kcal null = not logged. Pass null for days flagged as partially logged too.
 *   trend null = not known yet: no weigh-in on or after this day (or none before it).
 * @typedef {{date: string, value: number, low: number, high: number, logged: number, hold: (null|'weight'|'food')}} ExpenditurePoint
 *   logged = logged days among the LOGGED_WINDOW days before this one.
 *   hold = why the value could not move on this day: 'weight' while the day waits for a
 *   weigh-in, 'food' with fewer than MIN_LOGGED_DAYS logged days, null when it was updated
 *   (and on the days a seed fixes).
 */

function isLogged(day, today) {
  return !!day && day.date !== today && Number.isFinite(day.kcal) && day.kcal > 0;
}

function standardDeviation(values) {
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  return Math.sqrt(values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length);
}

/**
 * Run the expenditure estimate over consecutive calendar days.
 *
 * @param {ExpenditureDay[]} days consecutive calendar days, ascending. May start
 *   before opts.seed.date: those days only warm up the internal averages.
 *   Days with trend null wait for a weigh-in (see the module comment).
 * @param {object} opts
 * @param {number} opts.initial starting estimate, used when there is no seed
 * @param {{date: string, value: number}} [opts.seed] "the estimate on seed.date
 *   was value". Days up to and including seed.date are returned at that value;
 *   the algorithm runs freely from the next day.
 * @param {string} [opts.today] today's date; its intake is treated as not logged
 * @returns {ExpenditurePoint[]} one unrounded entry per input day; low/high is
 *   the flux range
 */
export function computeExpenditure(days, opts = {}) {
  if (!days || !days.length) return [];
  const seed = opts.seed && Number.isFinite(opts.seed.value) ? opts.seed : null;
  const today = opts.today ?? null;
  let estimate = seed ? seed.value : opts.initial;
  if (!Number.isFinite(estimate)) throw new Error('computeExpenditure needs opts.initial or opts.seed');

  let fast = estimate;
  let slow = estimate;
  const raws = [];
  const out = [];

  for (let i = 0; i < days.length; i++) {
    const day = days[i];
    const held = seed !== null && day.date <= seed.date;
    const settled = Number.isFinite(day.trend);
    let logged = 0;
    for (let k = 1; k <= LOGGED_WINDOW && i - k >= 0; k++) if (isLogged(days[i - k], today)) logged++;
    let hold = null;
    if (!settled) {
      // Waiting for a weigh-in: nothing is learned and nothing decays.
      if (!held) hold = 'weight';
    } else {
      if (i > 0) {
        const prev = days[i - 1];
        if (isLogged(prev, today) && Number.isFinite(prev.trend)) {
          const raw = prev.kcal - KCAL_PER_LB * (day.trend - prev.trend);
          fast += FAST_ALPHA * (raw - fast);
          slow += SLOW_ALPHA * (raw - slow);
          raws.push(raw);
          if (raws.length > FLUX_WINDOW) raws.shift();
        } else {
          fast += FAST_ALPHA * (estimate - fast);
          slow += SLOW_ALPHA * (estimate - slow);
        }
      }
      if (!held) {
        if (logged >= MIN_LOGGED_DAYS) {
          const confidence = logged / LOGGED_WINDOW;
          let step = GAIN * (fast - estimate);
          if (fast < estimate) step += DOWN_GAIN * Math.min(0, slow - estimate);
          estimate += confidence * step;
        } else hold = 'food';
      }
    }
    const half =
      raws.length >= 3
        ? Math.min(FLUX_MAX, Math.max(FLUX_MIN, FLUX_SPREAD_FACTOR * standardDeviation(raws)))
        : FLUX_DEFAULT;
    const skew = Math.max(-half / 2, Math.min(half / 2, FLUX_SKEW * (fast - estimate)));
    out.push({ date: day.date, value: estimate, low: estimate - half + skew, high: estimate + half + skew, logged, hold });
  }
  return out;
}

/** Days a weigh-in may be missing before the estimate is reported as on hold. */
export const WEIGH_IN_GRACE_DAYS = 1;

const dayNumber = (date) => {
  const [y, m, d] = date.split('-').map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / 86400000);
};

/**
 * Whether the estimate is moving right now and, if not, what it is waiting for.
 *
 * A weigh-in today or yesterday counts as current: the day in progress has simply
 * not been weighed yet. Longer than that and the estimate is waiting for a
 * weigh-in. With weigh-ins in place it can still be frozen for lack of logged food.
 *
 * @param {ExpenditurePoint[]} series one point per day, ending today (points taken
 *   from an import may lack `logged`)
 * @param {{today: string, lastWeighIn: (string|null)}} ctx lastWeighIn = date of the
 *   latest weigh-in, null when there is none
 * @returns {{hold: (null|'weight'|'food'), weighInDue: boolean, foodShort: boolean, started: boolean,
 *   lastWeighIn: (string|null), daysSinceWeighIn: (number|null), logged: (number|null), needed: number,
 *   window: number}} hold = what it is waiting for first; weighInDue and foodShort say which of the
 *   two inputs are missing (both can be: a weigh-in alone would then not get it moving);
 *   started = the estimate has been updated at least once (or comes with imported history);
 *   logged = logged days among the `window` days before today (null when unknown); needed = how
 *   many it takes
 */
export function expenditureStatus(series, { today, lastWeighIn = null } = {}) {
  const daysSinceWeighIn = lastWeighIn && today ? dayNumber(today) - dayNumber(lastWeighIn) : null;
  const last = series && series.length ? series[series.length - 1] : null;
  const logged = last && Number.isFinite(last.logged) ? last.logged : null;
  const weighInDue = !!last && (daysSinceWeighIn == null || daysSinceWeighIn > WEIGH_IN_GRACE_DAYS);
  const foodShort = !!last && logged != null && logged < MIN_LOGGED_DAYS;
  const hold = weighInDue ? 'weight' : foodShort ? 'food' : null;
  const started = !!series && series.some((p) => !p.hold);
  return {
    hold, weighInDue, foodShort, started, lastWeighIn: lastWeighIn || null, daysSinceWeighIn, logged,
    needed: MIN_LOGGED_DAYS, window: LOGGED_WINDOW,
  };
}

const ACTIVITY_FACTORS = {
  sedentary: 1.2,
  'mostly sedentary': 1.2,
  light: 1.375,
  'lightly active': 1.375,
  moderate: 1.55,
  'moderately active': 1.55,
  active: 1.725,
  'very active': 1.725,
  very: 1.725,
  extra: 1.9,
  'extremely active': 1.9,
};

/**
 * Starting estimate for someone with no history: Mifflin-St Jeor resting
 * energy times an activity factor.
 *
 * @param {object} p
 * @param {'male'|'female'|string} p.sex
 * @param {number} p.ageYears
 * @param {number} p.heightCm
 * @param {number} p.weightLb
 * @param {string|number} [p.activity] a factor (1.2 to 1.9) or one of
 *   'sedentary' | 'light' | 'moderate' | 'active' | 'extra' (default 'sedentary')
 * @returns {number} kcal per day, rounded
 */
export function initialExpenditureEstimate({ sex, ageYears, heightCm, weightLb, activity } = {}) {
  const kg = weightLb / 2.2046226218;
  const male = String(sex || '').toLowerCase().startsWith('m');
  const resting = 10 * kg + 6.25 * heightCm - 5 * ageYears + (male ? 5 : -161);
  let factor = 1.2;
  if (typeof activity === 'number' && activity > 0) factor = activity;
  else if (typeof activity === 'string') factor = ACTIVITY_FACTORS[activity.trim().toLowerCase()] ?? 1.2;
  return Math.round(resting * factor);
}
