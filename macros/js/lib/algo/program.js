/**
 * Calorie and macro program, goal progress, and the weight / expenditure
 * insight numbers. Formulas were checked against a real export.
 *
 * Pure module: no dependencies, no DOM. Weights in lb, dates as 'YYYY-MM-DD'.
 */

import { dayNumber, dayString } from './trend.js';

/** Energy per lb used for the goal deficit and the energy-balance insight. */
export const PROGRAM_KCAL_PER_LB = 3500;
/** Protein target in grams per lb of body weight (fitted to 2026 check-ins). */
export const PROTEIN_G_PER_LB = 1.0555;
/** Fat target as a fraction of calories. */
export const FAT_FRACTION = 0.3;
/** Trend points used for the weekly rate (today and the 19 days before). */
export const RATE_POINTS = 20;
/** Look-backs of the "changes" cards: an N-day change spans N points. */
export const CHANGE_DAYS = { d3: 3, d7: 7, d14: 14, d30: 30, d90: 90 };

/**
 * Daily calorie and macro targets.
 *
 * calories = expenditure -/+ rate * 3500 / 7; protein = floor(1.0555 g per lb);
 * fat = floor(30 % of calories / 9); carbs = the remaining calories / 4.
 *
 * @param {object} p
 * @param {number} p.expenditure kcal per day
 * @param {number} p.weightLb latest scale weight
 * @param {'lose'|'gain'|'maintain'} p.goalType
 * @param {number} p.rateLbPerWeek goal rate; the sign is ignored
 * @param {number} [p.heightCm] accepted, not used by the fitted rule
 * @param {string} [p.sex] accepted, not used by the fitted rule
 * @param {number} [p.proteinPerLb] override PROTEIN_G_PER_LB
 * @param {number} [p.fatFraction] override FAT_FRACTION
 * @returns {{calories: number, protein: number, fat: number, carbs: number, deficit: number}}
 *   deficit = expenditure - calories (positive when losing, negative when gaining)
 */
export function computeProgram({
  expenditure,
  weightLb,
  goalType,
  rateLbPerWeek,
  proteinPerLb = PROTEIN_G_PER_LB,
  fatFraction = FAT_FRACTION,
} = {}) {
  const rate = Math.abs(rateLbPerWeek || 0);
  const direction = goalType === 'lose' ? 1 : goalType === 'gain' ? -1 : 0;
  const deficit = Math.round((direction * rate * PROGRAM_KCAL_PER_LB) / 7);
  const calories = Math.round(expenditure) - deficit;
  const proteinExact = proteinPerLb * weightLb;
  const fatKcal = fatFraction * calories;
  const protein = Math.floor(proteinExact + 1e-9);
  const fat = Math.floor(fatKcal / 9 + 1e-9);
  const carbs = Math.max(0, Math.floor((calories - 4 * proteinExact - fatKcal) / 4 + 1e-9));
  return { calories, protein, fat, carbs, deficit };
}

/**
 * Goal progress as a share of time: elapsed days over elapsed days plus the
 * days still needed at the goal rate.
 *
 * @param {object} p
 * @param {string} p.startDate
 * @param {string} p.today
 * @param {number} p.trendLb current trend weight
 * @param {number} p.goalLb
 * @param {number} p.rateLbPerWeek goal rate; the sign is ignored
 * @param {number} [p.startLb] trend weight at the start; only used when the rate is 0
 * @param {'lose'|'gain'|'maintain'} [p.goalType] inferred from the weights when omitted
 * @returns {{elapsedDays: number, remainingDays: number, fraction: number, etaDate: (string|null)}}
 *   remainingDays is Infinity and etaDate null when the goal cannot be reached at rate 0
 */
export function goalProgress({ startDate, today, trendLb, goalLb, rateLbPerWeek, startLb, goalType } = {}) {
  const elapsedDays = Math.max(0, dayNumber(today) - dayNumber(startDate));
  let type = goalType;
  if (!type) type = trendLb > goalLb ? 'lose' : trendLb < goalLb ? 'gain' : 'maintain';
  let remainingLb = 0;
  if (type === 'lose') remainingLb = Math.max(0, trendLb - goalLb);
  else if (type === 'gain') remainingLb = Math.max(0, goalLb - trendLb);

  if (remainingLb === 0) {
    return { elapsedDays, remainingDays: 0, fraction: 1, etaDate: today };
  }
  const perDay = Math.abs(rateLbPerWeek || 0) / 7;
  if (perDay === 0) {
    const total = Number.isFinite(startLb) ? Math.abs(startLb - goalLb) : 0;
    const fraction = total > 0 ? Math.max(0, Math.min(1, 1 - remainingLb / total)) : 0;
    return { elapsedDays, remainingDays: Infinity, fraction, etaDate: null };
  }
  const remainingDays = remainingLb / perDay;
  const fraction = elapsedDays + remainingDays > 0 ? elapsedDays / (elapsedDays + remainingDays) : 1;
  const etaDate = dayString(dayNumber(today) + Math.ceil(remainingDays));
  return { elapsedDays, remainingDays, fraction, etaDate };
}

const round1 = (x) => Math.round(x * 10) / 10;

function valueByDate(series) {
  const map = new Map();
  for (const p of series || []) if (p && Number.isFinite(p.value)) map.set(p.date, p.value);
  return map;
}

function changes(map, today, round) {
  const now = map.get(today);
  const out = {};
  for (const [key, days] of Object.entries(CHANGE_DAYS)) {
    const then = map.get(dayString(dayNumber(today) - (days - 1)));
    out[key] = now === undefined || then === undefined ? null : round(round(now) - round(then));
  }
  return out;
}

/**
 * Numbers for the weight screen.
 *
 * - current: today's trend, 1 decimal.
 * - changes.dN: round1(trend today) - round1(trend N-1 days earlier), i.e. the
 *   window holds N daily points, both ends inclusive.
 * - weeklyRate: least-squares slope through the last 20 daily trend points, lb per week.
 * - energyBalancePerDay: weeklyRate * 3500 / 7 (negative = deficit).
 * - projection30: trend today + weeklyRate * 30 / 7.
 *
 * @param {{date: string, value: number}[]} trend one point per day
 * @param {string} today
 * @returns {{current: (number|null), changes: {d3: (number|null), d7: (number|null), d14: (number|null), d30: (number|null), d90: (number|null)}, weeklyRate: number, energyBalancePerDay: number, projection30: (number|null)}}
 */
export function weightInsights(trend, today) {
  const map = valueByDate(trend);
  const now = map.get(today);
  const end = dayNumber(today);
  const xs = [];
  const ys = [];
  for (let k = RATE_POINTS - 1; k >= 0; k--) {
    const v = map.get(dayString(end - k));
    if (v !== undefined) {
      xs.push(-k);
      ys.push(v);
    }
  }
  let weeklyRate = 0;
  if (xs.length >= 2) {
    const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
    const my = ys.reduce((a, b) => a + b, 0) / ys.length;
    let sxy = 0;
    let sxx = 0;
    for (let i = 0; i < xs.length; i++) {
      sxy += (xs[i] - mx) * (ys[i] - my);
      sxx += (xs[i] - mx) ** 2;
    }
    weeklyRate = sxx > 0 ? (sxy / sxx) * 7 : 0;
  }
  return {
    current: now === undefined ? null : round1(now),
    changes: changes(map, today, round1),
    weeklyRate,
    energyBalancePerDay: (weeklyRate * PROGRAM_KCAL_PER_LB) / 7,
    projection30: now === undefined ? null : now + (weeklyRate * 30) / 7,
  };
}

/**
 * Numbers for the expenditure screen.
 *
 * - current: today's value, rounded.
 * - changes.dN: round(value today) - round(value N-1 days earlier).
 *
 * @param {{date: string, value: number}[]} series one point per day
 * @param {string} today
 * @returns {{current: (number|null), changes: {d3: (number|null), d7: (number|null), d14: (number|null), d30: (number|null), d90: (number|null)}}}
 */
export function expenditureInsights(series, today) {
  const map = valueByDate(series);
  const now = map.get(today);
  return {
    current: now === undefined ? null : Math.round(now),
    changes: changes(map, today, Math.round),
  };
}
