// View-model helpers shared by the dashboard, strategy and detail screens.

import { state, trendSeries, expenditureSeries, totalsByDate, entriesByDate, activeGoal, currentTrend, expenditureOn, sortedWeights } from './store.js';
import { addDays, lastNDays, today as todayStr, weekStart, range, fmtMonthDay, fmtWeekdayMonthDay } from './dates.js';
import { goalProgress, weightInsights, expenditureInsights } from './algo/program.js';
import { expenditureStatus } from './algo/expenditure.js';

export function weightInfo() { return weightInsights(trendSeries().list, todayStr()); }
export function expInfo() { return expenditureInsights(expenditureSeries().list, todayStr()); }
/** Is the expenditure estimate moving, or what is it waiting for? See expenditureStatus(). */
export function expStatus() {
  const w = sortedWeights();
  return expenditureStatus(expenditureSeries().list, { today: todayStr(), lastWeighIn: w.length ? w[w.length - 1].date : null });
}
/**
 * Words for a held estimate: `tag` for the dashboard card, `title` + `text` for the expenditure screen.
 * Returns null while the estimate is updating.
 */
export function expHoldText(st = expStatus()) {
  if (!st.hold) return null;
  const how = 'The estimate compares what you eat with how your weight trend moves';
  if (st.hold === 'weight') {
    if (!st.lastWeighIn) {
      return { tag: 'Needs a weigh-in', title: 'Waiting for a weigh-in', text: `${how}. It starts moving once you have weighed in on two different days.` };
    }
    if (!st.started) {
      return { tag: 'Needs a weigh-in', title: 'Waiting for a weigh-in', text: `${how}. Your latest weigh-in was on ${fmtWeekdayMonthDay(st.lastWeighIn)}; it picks up with your next one.` };
    }
    return {
      tag: 'On hold · weigh in',
      title: `On hold: no weigh-in since ${fmtMonthDay(st.lastWeighIn)}`,
      text: `${how}, so without weigh-ins it has nothing to go on. Your next weigh-in brings it up to date, counting everything you logged in between.`,
    };
  }
  const n = st.logged ?? 0;
  return {
    tag: st.started ? 'On hold · log food' : `Needs ${st.needed} logged days`,
    title: st.started ? 'On hold: not enough food logged' : 'Getting started',
    text: `${how}. It needs at least ${st.needed} of the ${st.window} days before today fully logged; right now ${n === 1 ? '1 is' : `${n} are`}. Today counts from tomorrow, and partly logged days are left out.`,
  };
}

/** Last-7-day energy balance: per-day intake vs expenditure and the average daily balance (negative = deficit). */
export function energyBalance(days = 7, end = todayStr()) {
  const totals = totalsByDate();
  const list = lastNDays(end, days).map((date) => ({
    date, intake: totals.has(date) ? totals.get(date).n.kcal || 0 : null, exp: expenditureOn(date),
  }));
  const logged = list.filter((d) => d.intake != null && d.exp != null);
  const avg = logged.length ? logged.reduce((s, d) => s + (d.intake - d.exp), 0) / logged.length : null;
  return { list, avg };
}

export function goalInfo() {
  const g = activeGoal();
  if (!g) return null;
  const t = todayStr();
  const trend = currentTrend();
  const rateLb = Math.abs((g.ratePct / 100) * (trend ?? g.startLb ?? 0));
  const gp = trend == null ? null : goalProgress({ startDate: g.startDate, today: t, trendLb: trend, goalLb: g.goalLb, rateLbPerWeek: rateLb, startLb: g.startLb, goalType: g.type });
  return { goal: g, rateLb, ...(gp || { elapsedDays: 0, remainingDays: null, fraction: 0, etaDate: null }) };
}
/** Signed weekly goal rate in lb (negative for loss). */
export function goalRateLb(g, weightLb) {
  if (!g || g.type === 'maintain') return 0;
  const mag = Math.abs((g.ratePct / 100) * weightLb);
  return g.type === 'lose' ? -mag : mag;
}

/** Habit grid: last `n` days, plus count for the current Mon–Sun week. */
export function habit(kind, n = 30) {
  const t = todayStr();
  const has = kind === 'weigh' ? (d) => state.weights.has(d) : (d) => totalsByDate().has(d);
  const days = lastNDays(t, n).map((date) => ({ date, done: has(date) }));
  const week = range(weekStart(t), addDays(weekStart(t), 6)).filter(has).length;
  return { days, week };
}

/** Per-day macro totals for the last n days (null for unlogged days). */
export function macroDays(n = 7, end = todayStr()) {
  const totals = totalsByDate();
  return lastNDays(end, n).map((date) => (totals.has(date) ? { date, ...totals.get(date).n } : null));
}

export function loggedDayCount() { return entriesByDate().size; }
