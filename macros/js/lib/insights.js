// View-model helpers shared by the dashboard, strategy and detail screens.

import { state, trendSeries, expenditureSeries, totalsByDate, entriesByDate, activeGoal, currentTrend, expenditureOn, sortedWeights, isPartial, importReach } from './store.js';
import { addDays, diffDays, lastNDays, today as todayStr, weekStart, range, fmtMonthDay, fmtWeekdayMonthDay, fmtDayRuns } from './dates.js';
import { goalProgress, weightInsights, expenditureInsights } from './algo/program.js';
import { expenditureStatus } from './algo/expenditure.js';

export function weightInfo() { return weightInsights(trendSeries().list, todayStr()); }
export function expInfo() { return expenditureInsights(expenditureSeries().list, todayStr()); }
/** Days the "updating again" note stays up once a hold for missing food has ended. */
const RESUMED_NOTE_DAYS = 7;

/**
 * The latest stretch of days on which the estimate was held for lack of logged food, if it ended
 * within the last RESUMED_NOTE_DAYS days: from/to = first and last held day, since = the day the
 * estimate moved again. Null while it is still held and when nothing of the kind happened lately.
 */
function recentFoodHold(list) {
  let i = list.length - 1;
  while (i >= 0 && list[i].hold === 'weight') i--; // the newest days may still wait for a weigh-in
  let moving = 0;
  while (i >= 0 && !list[i].hold && moving < RESUMED_NOTE_DAYS) { i--; moving++; }
  if (i < 0 || !moving || list[i].hold !== 'food') return null;
  let j = i;
  while (j > 0 && list[j - 1].hold === 'food') j--;
  return { from: list[j].date, to: list[i].date, since: list[i + 1].date };
}

/**
 * Is the expenditure estimate moving, or what is it waiting for? expenditureStatus() plus what the
 * notices need to be specific:
 *   lastFood, daysSinceFood, todayHasFood   the last day with any food; whether today has food yet
 *   partialDays                             days marked as partly logged among the days it looks at
 *   gap {none, partial}                     of those days, the ones without food / marked as partly logged
 *   resumeOn                                while food is what is missing: the day it moves again if
 *                                           every day from today on is logged
 *   resumed {from, to, since, gap}          after such a hold has ended (see recentFoodHold): when it
 *                                           was, and the days behind it
 *   imported                                the history came from an import
 */
export function expStatus() {
  const w = sortedWeights();
  const t = todayStr();
  const list = expenditureSeries().list;
  const st = expenditureStatus(list, { today: t, lastWeighIn: w.length ? w[w.length - 1].date : null });
  const totals = totalsByDate();
  const has = (d) => { const x = totals.get(d); return !!x && x.n.kcal > 0; };
  const counts = (d) => has(d) && !isPartial(d);
  const gapIn = (days) => ({ none: days.filter((d) => !has(d)), partial: days.filter((d) => has(d) && isPartial(d)) });
  let lastFood = null;
  for (const d of totals.keys()) if (d <= t && has(d) && (!lastFood || d > lastFood)) lastFood = d;
  const week = range(addDays(t, -st.window), addDays(t, -1));
  let resumeOn = null;
  if (st.hold === 'food') {
    for (let k = 1; k <= st.window && !resumeOn; k++) {
      const d = addDays(t, k);
      if (range(addDays(d, -st.window), addDays(d, -1)).filter((x) => x >= t || counts(x)).length >= st.needed) resumeOn = d;
    }
  }
  const held = st.hold ? null : recentFoodHold(list);
  return {
    ...st, lastFood, daysSinceFood: lastFood ? diffDays(lastFood, t) : null, todayHasFood: has(t),
    partialDays: week.filter((d) => has(d) && isPartial(d)).length, imported: !!importReach().latest,
    gap: gapIn(week), resumeOn,
    resumed: held ? { ...held, gap: gapIn(range(addDays(held.from, -st.window), addDays(held.to, -1))) } : null,
  };
}
/** "Dec 9–13 have no food logged and Dec 5 is marked as partly logged" ('' when there is nothing to name). */
function gapWords(gap) {
  const parts = [];
  if (gap && gap.none.length) parts.push(`${fmtDayRuns(gap.none)} ${gap.none.length === 1 ? 'has' : 'have'} no food logged`);
  if (gap && gap.partial.length) parts.push(`${fmtDayRuns(gap.partial)} ${gap.partial.length === 1 ? 'is' : 'are'} marked as partly logged`);
  return parts.join(' and ');
}
/**
 * Words for a held estimate: `tag` for the dashboard card, `title` + `text` for the expenditure screen,
 * `fix` for "… first" in the check-in sheet. Returns null while the estimate is updating.
 */
export function expHoldText(st = expStatus()) {
  if (!st.hold) return null;
  const how = 'The estimate compares what you eat with how your weight trend moves';
  const n = st.logged ?? 0;
  // With nothing logged at all the title already says so; otherwise name the days that are missing.
  const gap = n > 0 ? gapWords(st.gap) : '';
  const need = `It needs at least ${st.needed} of the ${st.window} days before today fully logged; right now ${n === 1 ? '1 is' : `${n} are`}${gap ? ` (${gap})` : ''}.`;
  const notes = `${st.todayHasFood ? ' Today counts once the day is over.' : ''}${st.partialDays && !gap ? ' Days marked as partly logged are left out.' : ''}`;
  const resume = (again) => (st.resumeOn ? ` Logging every day from today, it starts moving${again ? ' again' : ''} on ${fmtWeekdayMonthDay(st.resumeOn)}.` : '');
  if (st.hold === 'weight') {
    if (!st.lastWeighIn) {
      return { tag: 'Needs a weigh-in', title: 'Waiting for a weigh-in', fix: 'Weigh in', text: `${how}. It starts moving once you have weighed in on two different days.` };
    }
    if (!st.started) {
      return { tag: 'Needs a weigh-in', title: 'Waiting for a weigh-in', fix: 'Weigh in', text: `${how}. Your latest weigh-in was on ${fmtWeekdayMonthDay(st.lastWeighIn)}; it picks up with your next one.` };
    }
    if (st.foodShort) {
      return {
        tag: 'On hold · weight + food',
        title: 'On hold: needs a weigh-in and logged food',
        fix: 'Weigh in and log food',
        text: `${how}, so it needs both. Your latest weigh-in was on ${fmtMonthDay(st.lastWeighIn)}, and of the ${st.window} days before today ${n === 0 ? 'none are' : n === 1 ? 'only 1 is' : `only ${n} are`} fully logged (it needs ${st.needed}).${notes} A weigh-in alone will not get it moving: ${st.imported ? 'log your food here as well, or import a newer export if you track it in another app.' : 'log your food here as well.'}`,
      };
    }
    return {
      tag: 'On hold · weigh in',
      title: `On hold: no weigh-in since ${fmtMonthDay(st.lastWeighIn)}`,
      fix: 'Weigh in',
      text: `${how}, so without weigh-ins it has nothing to go on. Your next weigh-in brings it up to date, counting everything you logged in between.`,
    };
  }
  if (!st.started) {
    return { tag: `Needs ${st.needed} logged days`, title: 'Getting started', fix: 'Log a few more days', text: `${how}. ${need}${notes}${resume(false)}` };
  }
  return {
    tag: 'On hold · log food',
    title: st.lastFood == null ? 'On hold: no food logged' : st.daysSinceFood >= 2 ? `On hold: no food logged since ${fmtMonthDay(st.lastFood)}` : 'On hold: not enough food logged',
    fix: 'Log a few more days',
    text: `Your weigh-ins are up to date, but on their own they cannot move the estimate: it compares what you eat with how your weight trend moves. ${need}${notes}${resume(true)}${st.imported ? ' If you track your food in another app, import a newer export instead.' : ''}`,
  };
}
/**
 * Words for an estimate that is moving again after a hold for missing food: `tag` for the dashboard
 * card, `title` + `text` for the expenditure screen. Null while it is held and when no such hold
 * ended lately. It is there because the first days after a hold look much like the hold itself.
 */
export function expResumedText(st = expStatus()) {
  if (st.hold || !st.resumed) return null;
  const r = st.resumed, n = st.logged ?? 0;
  const when = r.from === r.to ? `on ${fmtMonthDay(r.from)}` : `from ${fmtMonthDay(r.from)} to ${fmtMonthDay(r.to)}`;
  const why = gapWords(r.gap);
  return {
    tag: 'Updating again',
    title: `Updating again since ${fmtMonthDay(r.since)}`,
    text: `It was on hold ${when}${why ? `: ${why}, so` : ', because'} fewer than ${st.needed} of the ${st.window} days before were fully logged. It moves in small steps at first and picks up as the week fills in: ${n >= st.window ? `all ${st.window}` : `${n} of the ${st.window}`} days before today are fully logged now.`,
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
