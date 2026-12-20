import test from 'node:test';
import assert from 'node:assert/strict';

import { computeTrend, addDays, TREND_ALPHA } from '../js/lib/algo/trend.js';
import {
  computeExpenditure,
  expenditureStatus,
  initialExpenditureEstimate,
  KCAL_PER_LB,
  FAST_ALPHA,
  GAIN,
} from '../js/lib/algo/expenditure.js';
import { computeProgram, goalProgress, weightInsights, expenditureInsights } from '../js/lib/algo/program.js';

const close = (actual, expected, tol = 1e-9) =>
  assert.ok(Math.abs(actual - expected) <= tol, `expected ${actual} to be within ${tol} of ${expected}`);

/** Consecutive days from start; kcal and trend given as functions of the index. */
function makeDays(start, count, kcal, trend) {
  return Array.from({ length: count }, (_, i) => ({ date: addDays(start, i), kcal: kcal(i), trend: trend(i) }));
}

test('trend: starts at the first weigh-in and smooths with alpha 0.1', () => {
  const out = computeTrend(
    [
      { date: '2030-01-01', lb: 200 },
      { date: '2030-01-02', lb: 210 },
    ],
    { endDate: '2030-01-02' },
  );
  assert.deepEqual(out.map((p) => p.date), ['2030-01-01', '2030-01-02']);
  close(out[0].value, 200);
  close(out[1].value, 200 + TREND_ALPHA * 10);
});

test('trend: opts.initial sets the value before the first weigh-in', () => {
  const out = computeTrend([{ date: '2030-01-01', lb: 200 }], { endDate: '2030-01-01', initial: 190 });
  close(out[0].value, 191);
});

test('trend: gap days are linearly interpolated before smoothing', () => {
  const out = computeTrend(
    [
      { date: '2030-01-01', lb: 200 },
      { date: '2030-01-05', lb: 204 },
    ],
    { endDate: '2030-01-05' },
  );
  assert.equal(out.length, 5);
  let t = 200;
  for (const [i, w] of [200, 201, 202, 203, 204].entries()) {
    t += TREND_ALPHA * (w - t);
    close(out[i].value, t);
  }
});

test('trend: days after the last weigh-in carry that weight forward', () => {
  const out = computeTrend(
    [
      { date: '2030-01-01', lb: 200 },
      { date: '2030-01-02', lb: 210 },
    ],
    { endDate: '2030-01-04' },
  );
  assert.equal(out.length, 4);
  close(out[2].value, 201 + TREND_ALPHA * (210 - 201));
  assert.ok(out[3].value > out[2].value && out[3].value < 210);
});

test('trend: a seed continues from the day after and matches the full run', () => {
  const weighIns = [
    { date: '2030-01-01', lb: 180 },
    { date: '2030-01-02', lb: 181.4 },
    { date: '2030-01-04', lb: 179.2 },
    { date: '2030-01-07', lb: 182 },
    { date: '2030-01-08', lb: 181 },
  ];
  const full = computeTrend(weighIns, { endDate: '2030-01-10' });
  const seedPoint = full[4]; // 2030-01-05, inside the 01-04 .. 01-07 gap
  const seeded = computeTrend(weighIns, { endDate: '2030-01-10', seed: seedPoint });
  assert.equal(seeded[0].date, '2030-01-06');
  assert.equal(seeded.length, 5);
  for (const p of seeded) close(p.value, full.find((f) => f.date === p.date).value);
});

test('trend: no weigh-ins and no seed gives an empty series', () => {
  assert.deepEqual(computeTrend([], { endDate: '2030-01-10' }), []);
});

test('expenditure: stays put when intake matches the estimate at stable weight', () => {
  const days = makeDays('2030-01-01', 40, () => 2000, () => 150);
  const out = computeExpenditure(days, { initial: 2000 });
  assert.equal(out.length, 40);
  for (const p of out) {
    close(p.value, 2000, 1e-6);
    assert.ok(p.low < p.value && p.high > p.value);
  }
});

test('expenditure: needs three logged days before it moves', () => {
  const days = makeDays('2030-01-01', 10, () => 2600, () => 150);
  const out = computeExpenditure(days, { initial: 2000 });
  for (let i = 0; i <= 2; i++) assert.equal(out[i].value, 2000);
  assert.ok(out[3].value > 2000);
});

test('expenditure: first step follows the documented update rule', () => {
  const days = makeDays('2030-01-01', 4, () => 2600, () => 150);
  const out = computeExpenditure(days, { initial: 2000 });
  let fast = 2000;
  for (let i = 0; i < 3; i++) fast += FAST_ALPHA * (2600 - fast);
  close(out[3].value, 2000 + (3 / 7) * GAIN * (fast - 2000), 1e-9);
});

test('expenditure: converges to intake minus the energy of the weight change', () => {
  const lossPerDay = 0.1;
  const days = makeDays('2030-01-01', 500, () => 2000, (i) => 180 - lossPerDay * i);
  const out = computeExpenditure(days, { initial: 2000 });
  close(out.at(-1).value, 2000 + KCAL_PER_LB * lossPerDay, 2);
});

test('expenditure: freezes when logging stops and ignores unlogged days', () => {
  const days = makeDays('2030-01-01', 40, (i) => (i < 20 ? 2600 : null), () => 150);
  const out = computeExpenditure(days, { initial: 2000 });
  assert.ok(out[20].value > out[19].value, 'still moving the day after the last logged day');
  // logged days 0..19; day 25 looks back at days 18..24, of which only 2 are logged
  assert.equal(out[25].value, out[24].value);
  assert.equal(out[39].value, out[24].value);
});

test('expenditure: zero-calorie days count as not logged', () => {
  const zero = makeDays('2030-01-01', 12, () => 0, () => 150);
  for (const p of computeExpenditure(zero, { initial: 2000 })) assert.equal(p.value, 2000);
});

test('expenditure: falls faster than it rises for a mirrored input', () => {
  const up = computeExpenditure(makeDays('2030-01-01', 60, () => 2500, () => 150), { initial: 2000 });
  const down = computeExpenditure(makeDays('2030-01-01', 60, () => 1500, () => 150), { initial: 2000 });
  assert.ok(2000 - down.at(-1).value > up.at(-1).value - 2000);
});

test("expenditure: today's partial intake does not change today's value", () => {
  const base = makeDays('2030-01-01', 30, (i) => 2000 + 40 * (i % 5), (i) => 170 - 0.03 * i);
  const today = base.at(-1).date;
  const a = computeExpenditure(base, { initial: 2100, today });
  const b = computeExpenditure(
    base.map((d) => (d.date === today ? { ...d, kcal: 300 } : d)),
    { initial: 2100, today },
  );
  assert.equal(a.at(-1).value, b.at(-1).value);
});

test('expenditure: seed holds the value through seed.date, then runs on', () => {
  const days = makeDays('2030-01-01', 90, () => 2600, () => 150);
  const seedDate = days[59].date;
  const out = computeExpenditure(days, { seed: { date: seedDate, value: 2200 } });
  assert.equal(out.length, 90);
  for (let i = 0; i <= 59; i++) assert.equal(out[i].value, 2200);
  assert.ok(out[60].value > 2200, 'warm-up context lets it move on the first day after the seed');
  assert.ok(out[89].value > out[60].value && out[89].value < 2600);
  for (const p of out) assert.ok(Number.isFinite(p.low) && Number.isFinite(p.high) && p.low < p.high);
});

test('expenditure: flux range widens with noisier intake', () => {
  const calm = computeExpenditure(makeDays('2030-01-01', 30, () => 2000, () => 150), { initial: 2000 });
  const noisy = computeExpenditure(
    makeDays('2030-01-01', 30, (i) => (i % 2 ? 3200 : 800), () => 150),
    { initial: 2000 },
  );
  const width = (p) => p.high - p.low;
  assert.ok(width(noisy.at(-1)) > width(calm.at(-1)));
});

test('expenditure: days without a known trend wait and keep the value', () => {
  // Intake far below the estimate. With a (carried-forward) flat trend the estimate would slide down;
  // with the trend unknown from day 20 on it must not move at all.
  const known = makeDays('2030-01-01', 40, () => 1500, () => 150);
  const waiting = known.map((d, i) => (i >= 20 ? { ...d, trend: null } : d));
  const a = computeExpenditure(known, { initial: 2200 });
  const b = computeExpenditure(waiting, { initial: 2200 });
  for (let i = 0; i < 20; i++) assert.equal(b[i].value, a[i].value);
  assert.ok(a[39].value < a[19].value - 20, 'with a flat trend it keeps falling');
  for (let i = 20; i < 40; i++) {
    assert.equal(b[i].value, b[19].value);
    assert.equal(b[i].hold, 'weight');
    assert.deepEqual([b[i].low, b[i].high], [b[19].low, b[19].high]);
  }
});

test('expenditure: nothing decays while it waits, so a filled-in gap is a normal run', () => {
  const days = makeDays('2030-01-01', 30, (i) => 2000 + 30 * (i % 4), (i) => 170 - 0.04 * i);
  const full = computeExpenditure(days, { initial: 2300 });
  // The same days seen earlier, when the trend of the last ten was not known yet...
  const early = computeExpenditure(days.map((d, i) => (i >= 20 ? { ...d, trend: null } : d)), { initial: 2300 });
  assert.equal(early[29].value, full[19].value);
  // ...and days before the first weigh-in wait as well.
  const lead = computeExpenditure(days.map((d, i) => (i < 5 ? { ...d, trend: null } : d)), { initial: 2300 });
  for (let i = 0; i < 5; i++) { assert.equal(lead[i].value, 2300); assert.equal(lead[i].hold, 'weight'); }
  assert.ok(lead[29].value !== 2300);
});

test('expenditure: each point says whether it moved, and how many days were logged', () => {
  const days = makeDays('2030-01-01', 30, (i) => (i < 12 || i > 24 ? 2600 : null), () => 150);
  const out = computeExpenditure(days, { initial: 2000 });
  assert.deepEqual(out.slice(0, 4).map((p) => [p.logged, p.hold]), [[0, 'food'], [1, 'food'], [2, 'food'], [3, null]]);
  assert.equal(out[11].hold, null);
  // days 12..24 unlogged: day 17 looks back at days 10..16, of which two are logged
  assert.deepEqual([out[16].logged, out[16].hold], [3, null]);
  assert.deepEqual([out[17].logged, out[17].hold], [2, 'food']);
  assert.deepEqual([out[27].logged, out[27].hold], [2, 'food']);
  assert.deepEqual([out[28].logged, out[28].hold], [3, null]);
  // a seed fixes its days: they carry no marker
  const seeded = computeExpenditure(days, { seed: { date: days[9].date, value: 2100 } });
  for (let i = 0; i <= 9; i++) assert.equal(seeded[i].hold, null);
});

test('expenditureStatus: a weigh-in today or yesterday is current, older is a hold', () => {
  const pt = (date, logged, hold = null) => ({ date, value: 2000, low: 1950, high: 2050, logged, hold });
  const series = [pt('2030-01-08', 7), pt('2030-01-09', 7), pt('2030-01-10', 7, 'weight')];
  const at = (lastWeighIn, s = series) => expenditureStatus(s, { today: '2030-01-10', lastWeighIn });
  assert.equal(at('2030-01-10').hold, null);
  assert.equal(at('2030-01-09').hold, null);
  assert.deepEqual(at('2030-01-08'), { hold: 'weight', weighInDue: true, foodShort: false, started: true, lastWeighIn: '2030-01-08', daysSinceWeighIn: 2, logged: 7, needed: 3, window: 7 });
  assert.deepEqual(at(null), { hold: 'weight', weighInDue: true, foodShort: false, started: true, lastWeighIn: null, daysSinceWeighIn: null, logged: 7, needed: 3, window: 7 });
  // with weigh-ins in place, too few logged days is the reason
  const starved = [pt('2030-01-09', 3), pt('2030-01-10', 2, 'food')];
  const fed = at('2030-01-10', starved);
  assert.deepEqual([fed.hold, fed.logged, fed.weighInDue, fed.foodShort], ['food', 2, false, true]);
  // weigh-ins come first when both are missing, and the status says that food is short too:
  // a weigh-in alone would not get the estimate moving
  const both = at('2030-01-03', starved);
  assert.deepEqual([both.hold, both.weighInDue, both.foodShort], ['weight', true, true]);
  // neither is missing
  assert.deepEqual([at('2030-01-10').weighInDue, at('2030-01-10').foodShort], [false, false]);
  // never updated yet
  assert.equal(at('2030-01-10', [pt('2030-01-09', 0, 'food'), pt('2030-01-10', 1, 'food')]).started, false);
  // imported points carry neither marker: nothing to report
  assert.equal(at('2030-01-10', [{ date: '2030-01-10', value: 2000 }]).hold, null);
  // no data at all
  assert.deepEqual(expenditureStatus([], { today: '2030-01-10', lastWeighIn: null }), { hold: null, weighInDue: false, foodShort: false, started: false, lastWeighIn: null, daysSinceWeighIn: null, logged: null, needed: 3, window: 7 });
});

test('expenditure: requires a starting value', () => {
  assert.throws(() => computeExpenditure(makeDays('2030-01-01', 3, () => 2000, () => 150), {}));
  assert.deepEqual(computeExpenditure([], { initial: 2000 }), []);
});

test('initialExpenditureEstimate: Mifflin-St Jeor times activity factor', () => {
  const kg = 176 / 2.2046226218;
  const resting = 10 * kg + 6.25 * 178 - 5 * 40 + 5;
  assert.equal(
    initialExpenditureEstimate({ sex: 'male', ageYears: 40, heightCm: 178, weightLb: 176, activity: 'sedentary' }),
    Math.round(resting * 1.2),
  );
  assert.equal(
    initialExpenditureEstimate({ sex: 'female', ageYears: 40, heightCm: 178, weightLb: 176, activity: 1.5 }),
    Math.round((resting - 166) * 1.5),
  );
  assert.ok(
    initialExpenditureEstimate({ sex: 'male', ageYears: 40, heightCm: 178, weightLb: 176, activity: 'moderate' }) >
      initialExpenditureEstimate({ sex: 'male', ageYears: 40, heightCm: 178, weightLb: 176 }),
  );
});

test('computeProgram: loss goal', () => {
  const p = computeProgram({ expenditure: 2400, weightLb: 200, goalType: 'lose', rateLbPerWeek: 1, heightCm: 180, sex: 'male' });
  assert.deepEqual(p, { calories: 1900, protein: 211, fat: 63, carbs: 121, deficit: 500 });
});

test('computeProgram: gain and maintain', () => {
  const gain = computeProgram({ expenditure: 2400, weightLb: 200, goalType: 'gain', rateLbPerWeek: 0.5 });
  assert.equal(gain.calories, 2650);
  assert.equal(gain.deficit, -250);
  const keep = computeProgram({ expenditure: 2400.4, weightLb: 200, goalType: 'maintain', rateLbPerWeek: 1 });
  assert.equal(keep.calories, 2400);
  assert.equal(keep.deficit, 0);
  assert.equal(keep.fat, 80);
});

test('computeProgram: carbs never go negative', () => {
  const p = computeProgram({ expenditure: 1500, weightLb: 300, goalType: 'lose', rateLbPerWeek: 2 });
  assert.equal(p.carbs, 0);
});

test('goalProgress: elapsed time over elapsed plus remaining time', () => {
  const g = goalProgress({
    startDate: '2030-01-01',
    today: '2030-04-11',
    trendLb: 190,
    goalLb: 180,
    rateLbPerWeek: 1,
    startLb: 204,
    goalType: 'lose',
  });
  assert.equal(g.elapsedDays, 100);
  close(g.remainingDays, 70);
  close(g.fraction, 100 / 170);
  assert.equal(g.etaDate, '2030-06-20');
});

test('goalProgress: gain goals, reached goals and a zero rate', () => {
  const gain = goalProgress({ startDate: '2030-01-01', today: '2030-01-31', trendLb: 150, goalLb: 153, rateLbPerWeek: -0.5 });
  close(gain.remainingDays, 42);
  close(gain.fraction, 30 / 72);

  const done = goalProgress({ startDate: '2030-01-01', today: '2030-01-31', trendLb: 179, goalLb: 180, rateLbPerWeek: 1, goalType: 'lose' });
  assert.deepEqual(done, { elapsedDays: 30, remainingDays: 0, fraction: 1, etaDate: '2030-01-31' });

  const stalled = goalProgress({ startDate: '2030-01-01', today: '2030-01-31', trendLb: 190, goalLb: 180, rateLbPerWeek: 0, startLb: 200, goalType: 'lose' });
  assert.equal(stalled.etaDate, null);
  assert.equal(stalled.remainingDays, Infinity);
  close(stalled.fraction, 0.5);
});

test('weightInsights: changes span N points and the rate is a regression slope', () => {
  const trend = Array.from({ length: 120 }, (_, i) => ({ date: addDays('2030-01-01', i), value: 200 - 0.1 * i }));
  const today = trend.at(-1).date;
  const w = weightInsights(trend, today);
  close(w.current, 188.1);
  close(w.changes.d3, -0.2);
  close(w.changes.d7, -0.6);
  close(w.changes.d14, -1.3);
  close(w.changes.d30, -2.9);
  close(w.changes.d90, -8.9);
  close(w.weeklyRate, -0.7, 1e-9);
  close(w.energyBalancePerDay, -350, 1e-6);
  close(w.projection30, 188.1 - 3, 1e-9);
});

test('weightInsights: changes use the rounded endpoints', () => {
  const trend = [
    { date: '2030-01-01', value: 200.14 },
    { date: '2030-01-02', value: 200.11 },
    { date: '2030-01-03', value: 200.06 },
  ];
  const w = weightInsights(trend, '2030-01-03');
  assert.equal(w.changes.d3, 0);
  assert.equal(w.changes.d7, null);
});

test('expenditureInsights: changes span N points of rounded values', () => {
  const series = Array.from({ length: 100 }, (_, i) => ({ date: addDays('2030-01-01', i), value: 2000 + 2.4 * i }));
  const today = series.at(-1).date;
  const e = expenditureInsights(series, today);
  assert.equal(e.current, 2238);
  assert.equal(e.changes.d3, 2238 - Math.round(2000 + 2.4 * 97));
  assert.equal(e.changes.d7, 2238 - Math.round(2000 + 2.4 * 93));
  assert.equal(e.changes.d90, 2238 - Math.round(2000 + 2.4 * 10));
  assert.equal(expenditureInsights(series, '2031-01-01').current, null);
});
