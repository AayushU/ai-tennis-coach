// Store-level tests for the derived series: trend weight across the import boundary, the expenditure
// estimate while weigh-ins are missing, and the day the export was made. All data here is made up.
import test from 'node:test';
import assert from 'node:assert/strict';

// ---- a minimal in-memory stand-in for IndexedDB: just what js/lib/db.js uses ----
function memoryIndexedDB() {
  const stores = new Map(); // name -> { keyPath, rows: Map }
  const later = (fn) => queueMicrotask(fn);
  const db = {
    objectStoreNames: { contains: (name) => stores.has(name) },
    createObjectStore(name, { keyPath }) { stores.set(name, { keyPath, rows: new Map() }); },
    transaction() {
      const t = {
        oncomplete: null, onerror: null, onabort: null,
        objectStore(name) {
          const s = stores.get(name);
          return {
            put(v) { s.rows.set(v[s.keyPath], structuredClone(v)); },
            delete(k) { s.rows.delete(k); },
            clear() { s.rows.clear(); },
            getAll() {
              const r = { result: [...s.rows.values()].map((v) => structuredClone(v)), onsuccess: null, onerror: null };
              later(() => r.onsuccess && r.onsuccess());
              return r;
            },
          };
        },
      };
      later(() => t.oncomplete && t.oncomplete());
      return t;
    },
  };
  return {
    open() {
      const req = { result: db, onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null };
      later(() => { if (!stores.size && req.onupgradeneeded) req.onupgradeneeded(); if (req.onsuccess) req.onsuccess(); });
      return req;
    },
  };
}
globalThis.indexedDB = memoryIndexedDB();

const store = await import('../js/lib/store.js');
const { setNow, addDays, range } = await import('../js/lib/dates.js');
const { expStatus, expHoldText, expResumedText } = await import('../js/lib/insights.js');

const close = (actual, expected, tol = 1e-9) =>
  assert.ok(Math.abs(actual - expected) <= tol, `expected ${actual} to be within ${tol} of ${expected}`);

/** Pin the clock to 10:00 local time on `date`. */
function clock(date) {
  const [y, m, d] = date.split('-').map(Number);
  setNow(new Date(y, m - 1, d, 10).getTime());
}
/** Empty store with the clock on `date`. */
async function fresh(date) {
  clock(date);
  await store.wipeAll();
}
let seq = 0;
const meal = (date, kcal) => ({ id: 'e' + ++seq, date, time: '12:00', name: 'Meal', qty: 1, unit: 'serving', n: { kcal, protein: 100, fat: 60, carbs: 200 }, src: 'app' });
const values = () => store.expenditureSeries().list;
const on = (date) => store.expenditureSeries().map.get(date);

/** A made-up export: 60 days of weigh-ins, trend, expenditure and day totals ending on `exportDay`. */
function workbook(exportDay) {
  const days = range(addDays(exportDay, -59), exportDay);
  const weight = (i) => 180 - 0.05 * i + (i % 2 ? 0.3 : -0.3);
  let trend = weight(0);
  const trends = days.map((d, i) => (trend += 0.1 * (weight(i) - trend)));
  return {
    'Scale Weight': [['Date', 'Weight (lb)']].concat(days.map((d, i) => [d, weight(i)])),
    'Weight Trend': [['Date', 'Trend Weight (lb)']].concat(days.map((d, i) => [d, trends[i]])),
    Expenditure: [['Date', 'Expenditure']].concat(days.map((d, i) => [d, 2400 + i])),
    // The export was made part-way through its last day, so that day's total is small.
    'Calories & Macros': [['Date', 'Calories (kcal)', 'Protein (g)', 'Fat (g)', 'Carbs (g)']]
      .concat(days.map((d) => [d, d === exportDay ? 700 : 2300, 150, 70, 250])),
  };
}

test('store: with no newer weigh-in the estimate holds instead of sliding towards the intake', async () => {
  await fresh('2030-01-20');
  store.setWeight('2030-01-01', 180);
  store.addEntries(range('2030-01-01', '2030-01-19').map((d) => meal(d, 1500)));
  const held = values();
  assert.equal(held.length, 20);
  assert.ok(held[0].value > 1900, 'the starting estimate is far above the 1500 kcal intake');
  for (const p of held) assert.equal(p.value, held[0].value);
  for (const p of held.slice(1)) assert.equal(p.hold, 'weight');
  const st = expStatus();
  assert.deepEqual({ hold: st.hold, lastWeighIn: st.lastWeighIn, days: st.daysSinceWeighIn, started: st.started },
    { hold: 'weight', lastWeighIn: '2030-01-01', days: 19, started: false });
  assert.equal(expHoldText().tag, 'Needs a weigh-in');
});

test('store: the next weigh-in brings the estimate up to date over the whole gap', async () => {
  await fresh('2030-01-20');
  store.setWeight('2030-01-01', 180);
  store.addEntries(range('2030-01-01', '2030-01-19').map((d) => meal(d, 1500)));
  const before = values()[0].value;
  store.setWeight('2030-01-20', 174);
  const after = values();
  assert.equal(after[0].value, before);
  assert.ok(after.slice(4).every((p) => p.hold === null), 'every day is settled once the weigh-in exists');
  assert.ok(after.at(-1).value !== before, 'the estimate moved');
  assert.equal(expStatus().hold, null);
  assert.equal(expHoldText(), null);

  // Same data entered in the other order gives the same series: nothing depends on when a weigh-in arrived.
  const first = after.map((p) => p.value);
  await fresh('2030-01-20');
  store.setWeights([{ date: '2030-01-01', lb: 180 }, { date: '2030-01-20', lb: 174 }]);
  store.addEntries(range('2030-01-01', '2030-01-19').map((d) => meal(d, 1500)));
  assert.deepEqual(values().map((p) => p.value), first);
});

test('store: a weigh-in yesterday still counts as current, two days without one is a hold', async () => {
  await fresh('2030-01-20');
  store.setWeights(range('2030-01-01', '2030-01-19').map((d, i) => ({ date: d, lb: 180 - 0.1 * i })));
  store.addEntries(range('2030-01-01', '2030-01-19').map((d) => meal(d, 2000)));
  assert.equal(expStatus().hold, null);
  assert.equal(on('2030-01-20').hold, 'weight', 'today itself waits for its weigh-in');
  assert.equal(on('2030-01-20').value, on('2030-01-19').value);
  clock('2030-01-21');
  assert.equal(store.refreshIfDayChanged(), true);
  assert.equal(expStatus().hold, 'weight');
  assert.equal(expHoldText().tag, 'On hold · weigh in');
  assert.match(expHoldText().title, /Jan 19/);
});

test('store: too few logged days is reported as a food hold', async () => {
  await fresh('2030-01-20');
  store.setWeights(range('2030-01-01', '2030-01-20').map((d, i) => ({ date: d, lb: 180 - 0.1 * i })));
  store.addEntries(range('2030-01-01', '2030-01-10').concat(['2030-01-18', '2030-01-19']).map((d) => meal(d, 2000)));
  const st = expStatus();
  assert.deepEqual({ hold: st.hold, logged: st.logged, started: st.started }, { hold: 'food', logged: 2, started: true });
  assert.equal(on('2030-01-20').hold, 'food');
  assert.equal(expHoldText().tag, 'On hold · log food');
  assert.match(expHoldText().text, /right now 2 are/);
});

test('store: after an import the estimate waits at the imported value until a weigh-in arrives', async () => {
  const D = '2030-03-01';
  await fresh(D);
  await store.applyImport({ sheets: workbook(D) });
  assert.equal(store.currentExpenditure(), 2459);
  assert.equal(expStatus().hold, null, 'on the day of the import nothing is on hold');

  clock(addDays(D, 15));
  assert.equal(store.refreshIfDayChanged(), true);
  assert.equal(store.refreshIfDayChanged(), false);
  store.addEntries(range(addDays(D, 1), addDays(D, 14)).map((d) => meal(d, 1800)));
  const after = values().filter((p) => p.date > D);
  assert.equal(after.length, 15);
  for (const p of after) { assert.equal(p.value, 2459); assert.equal(p.hold, 'weight'); }
  const st = expStatus();
  assert.deepEqual({ hold: st.hold, lastWeighIn: st.lastWeighIn, days: st.daysSinceWeighIn, started: st.started },
    { hold: 'weight', lastWeighIn: D, days: 15, started: true });

  // The trend eases towards the last weigh-in while it waits.
  const lastLb = store.sortedWeights().at(-1).lb, seedTrend = store.state.imp.trend[D];
  close(store.trendOn(addDays(D, 1)), seedTrend + 0.1 * (lastLb - seedTrend));
});

test('store: the gap after an import is filled in from the last imported weigh-in', async () => {
  const D = '2030-03-01';
  await fresh(D);
  await store.applyImport({ sheets: workbook(D) });
  clock(addDays(D, 10));
  store.refreshIfDayChanged();
  store.addEntries(range(addDays(D, 1), addDays(D, 9)).map((d) => meal(d, 1800)));
  const lastLb = store.sortedWeights().at(-1).lb, seedTrend = store.state.imp.trend[D];
  store.setWeight(addDays(D, 10), lastLb - 5);
  // Day one of the gap sits a tenth of the way from the last imported weigh-in to the new one...
  close(store.trendOn(addDays(D, 1)), seedTrend + 0.1 * (lastLb - 0.5 - seedTrend));
  // ...and the estimate has been brought up to date over the gap.
  const after = values().filter((p) => p.date > D);
  assert.ok(after.every((p) => p.hold === null));
  assert.ok(after.at(-1).value !== 2459 && new Set(after.map((p) => p.value)).size === after.length, 'it moves on every day of the gap');
  assert.equal(expStatus().hold, null);
});

test('store: the day an export was made counts only once something is logged on it here', async () => {
  const D = '2030-03-01';
  await fresh(D);
  await store.applyImport({ sheets: workbook(D) });
  assert.equal(store.isPartial(D), true, 'an untouched export day is only part of a day');
  assert.equal(store.isPartial(addDays(D, -1)), false);

  const extra = meal(D, 900);
  store.addEntries([extra]);
  assert.equal(store.isPartial(D), false, 'adding to the day makes it count');
  store.deleteEntry(extra.id);
  assert.equal(store.isPartial(D), true);

  store.setPartial(D, false);
  assert.equal(store.isPartial(D), false, 'it can be marked as fully logged');
  store.setPartial(D, true);
  assert.equal(store.isPartial(D), true);

  const other = addDays(D, -3);
  store.setPartial(other, true);
  assert.equal(store.isPartial(other), true);
  store.setPartial(other, false);
  assert.equal(store.isPartial(other), false);
  assert.equal(other in store.state.imp.partial, false, 'ordinary days keep no flag when they are complete');
});

test('store: screens move on to the new day when the calendar day changes', async () => {
  await fresh('2030-01-20');
  store.setWeight('2030-01-20', 180);
  store.addEntries([meal('2030-01-20', 2000)]);
  assert.equal(values().at(-1).date, '2030-01-20');
  assert.equal(store.refreshIfDayChanged(), false);
  clock('2030-01-22');
  assert.equal(store.refreshIfDayChanged(), true);
  assert.equal(values().at(-1).date, '2030-01-22');
  assert.equal(store.trendSeries().list.at(-1).date, '2030-01-22');
});

test('store: weigh-ins alone do not move the estimate, and the notice says that food is what is missing', async () => {
  const D = '2030-03-01';
  await fresh(D);
  await store.applyImport({ sheets: workbook(D) });
  clock(addDays(D, 15));
  store.refreshIfDayChanged();
  // a weigh-in arrives for every day since the import (as a sync would deliver them), but no food is logged
  store.setWeights(range(addDays(D, 1), addDays(D, 15)).map((date, k) => ({ date, lb: 177 - 0.05 * k + (k % 2 ? 0.3 : -0.3), src: 'ghealth' })));
  const after = values().filter((p) => p.date > D);
  // the first days still see three logged days behind them; after that nothing can move
  assert.deepEqual(after.map((p) => p.hold), [null, null, null, null].concat(Array(11).fill('food')));
  assert.deepEqual(after.map((p) => p.logged), [6, 5, 4, 3, 2, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  for (const p of after.slice(4)) assert.equal(p.value, after[3].value);

  const st = expStatus();
  assert.deepEqual(
    { hold: st.hold, weighInDue: st.weighInDue, foodShort: st.foodShort, logged: st.logged, lastFood: st.lastFood, since: st.daysSinceFood, imported: st.imported },
    { hold: 'food', weighInDue: false, foodShort: true, logged: 0, lastFood: D, since: 15, imported: true });
  const words = expHoldText();
  assert.equal(words.tag, 'On hold · log food');
  assert.equal(words.title, 'On hold: no food logged since Mar 1');
  assert.match(words.text, /^Your weigh-ins are up to date, but on their own they cannot move the estimate/);
  assert.match(words.text, /at least 3 of the 7 days before today fully logged; right now 0 are\. Logging every day/, 'with nothing logged the title names the gap, the text does not repeat it');
  assert.match(words.text, /Logging every day from today, it starts moving again on Tue, Mar 19\. If you track your food in another app, import a newer export instead\.$/);
  assert.equal(st.resumeOn, addDays(D, 18), 'three logged days from today: the day after them');
  assert.equal(expResumedText(), null, 'nothing has resumed while it is held');

  // three logged days are enough to get it going again
  store.addEntries(range(addDays(D, 12), addDays(D, 14)).map((d) => meal(d, 2000)));
  assert.equal(expStatus().hold, null);
  assert.equal(expHoldText(), null);
  assert.ok(values().at(-1).value !== after[3].value, 'the estimate moves again');
});

test('store: the notice follows what is logged: one day short, food today, a partly logged day', async () => {
  await fresh('2030-01-20');
  store.setWeights(range('2030-01-01', '2030-01-20').map((date, k) => ({ date, lb: 180 - 0.05 * k, src: 'app' })));
  store.addEntries(range('2030-01-01', '2030-01-10').map((d) => meal(d, 2000)).concat([meal('2030-01-18', 2000), meal('2030-01-19', 2000)]));
  let words = expHoldText();
  assert.equal(words.title, 'On hold: not enough food logged', 'food was logged yesterday, there is just too little of it');
  assert.match(words.text, /right now 2 are \(Jan 13–17 have no food logged\)\. Logging every day from today, it starts moving again on Mon, Jan 21\.$/, 'the missing days are named; no import to point to');
  assert.deepEqual(expStatus().gap, { none: range('2030-01-13', '2030-01-17'), partial: [] });
  store.addEntries([meal('2030-01-20', 600)]);
  assert.match(expHoldText().text, /right now 2 are \(Jan 13–17 have no food logged\)\. Today counts once the day is over\. Logging every day from today, it starts moving again on Mon, Jan 21\.$/);
  store.setPartial('2030-01-19', true);
  assert.equal(expStatus().logged, 1);
  assert.equal(expStatus().resumeOn, '2030-01-22', 'one logged day fewer behind it: a day later');
  assert.match(expHoldText().text, /right now 1 is \(Jan 13–17 have no food logged and Jan 19 is marked as partly logged\)\. Today counts once the day is over\. Logging every day from today, it starts moving again on Tue, Jan 22\.$/);
});

test('store: with neither a weigh-in nor food the notice asks for both, and a weigh-in alone does not lift it', async () => {
  const D = '2030-03-01';
  await fresh(D);
  await store.applyImport({ sheets: workbook(D) });
  clock(addDays(D, 15));
  store.refreshIfDayChanged();
  const st = expStatus();
  assert.deepEqual({ hold: st.hold, weighInDue: st.weighInDue, foodShort: st.foodShort }, { hold: 'weight', weighInDue: true, foodShort: true });
  const words = expHoldText();
  assert.equal(words.tag, 'On hold · weight + food');
  assert.equal(words.title, 'On hold: needs a weigh-in and logged food');
  assert.equal(words.fix, 'Weigh in and log food');
  assert.match(words.text, /so it needs both\. Your latest weigh-in was on Mar 1, and of the 7 days before today none are fully logged \(it needs 3\)\./);
  assert.match(words.text, /A weigh-in alone will not get it moving: log your food here as well, or import a newer export if you track it in another app\.$/);

  store.setWeight(addDays(D, 15), 176);
  assert.equal(expStatus().hold, 'food');
  assert.equal(expHoldText().tag, 'On hold · log food');
});

test('store: after a gap in the food log the estimate holds, moves again, and says so for a week', async () => {
  const D = '2030-03-01';
  const day = (n) => addDays(D, n);
  const weigh = (to) => store.setWeights(range(day(1), day(to)).map((date, k) => ({ date, lb: 177 - 0.05 * k + (k % 2 ? 0.3 : -0.3), src: 'ghealth' })));
  const goTo = (n) => { clock(day(n)); store.refreshIfDayChanged(); weigh(n); };
  await fresh(D);
  await store.applyImport({ sheets: workbook(D) });
  // food on the three days after the import, nothing for five days, then every day again
  store.addEntries(range(day(1), day(3)).map((d) => meal(d, 2000)));

  // the day logging resumes: two logged days behind it, so it is held, and the notice names the gap
  goTo(9);
  store.addEntries([meal(day(9), 700)]);
  let st = expStatus();
  assert.deepEqual({ hold: st.hold, logged: st.logged, resumeOn: st.resumeOn, gap: st.gap },
    { hold: 'food', logged: 2, resumeOn: day(12), gap: { none: range(day(4), day(8)), partial: [] } });
  let words = expHoldText();
  assert.equal(words.title, 'On hold: not enough food logged');
  assert.match(words.text, /right now 2 are \(Mar 5–9 have no food logged\)\. Today counts once the day is over\. Logging every day from today, it starts moving again on Wed, Mar 13\./);
  assert.equal(expResumedText(), null);

  // the promise holds on the two days after it
  for (const n of [10, 11]) {
    goTo(n);
    store.addEntries([meal(day(n - 1), 1300), meal(day(n), 700)]);
    assert.equal(expStatus().hold, 'food', `day ${n}`);
    assert.equal(expStatus().resumeOn, day(12), `day ${n}`);
  }

  // three logged days behind it: it moves again, in small steps, and a note says what happened
  goTo(15);
  store.addEntries(range(day(11), day(14)).map((d) => meal(d, d === day(11) ? 1300 : 2000)));
  const after = values().filter((p) => p.date > D);
  assert.deepEqual(after.map((p) => p.hold), Array(8).fill(null).concat(['food', 'food', 'food'], Array(4).fill(null)));
  assert.deepEqual(after.map((p) => p.logged), [6, 6, 6, 6, 5, 4, 3, 3, 2, 2, 2, 3, 4, 5, 6]);
  assert.equal(on(day(11)).value, on(day(8)).value, 'flat across the hold');
  assert.ok(on(day(12)).value !== on(day(11)).value, 'moving from the fourth day');
  st = expStatus();
  assert.equal(st.hold, null);
  assert.equal(expHoldText(), null);
  assert.deepEqual(st.resumed, { from: day(9), to: day(11), since: day(12), gap: { none: range(day(4), day(8)), partial: [] } });
  const note = expResumedText();
  assert.equal(note.tag, 'Updating again');
  assert.equal(note.title, 'Updating again since Mar 13');
  assert.equal(note.text, 'It was on hold from Mar 10 to Mar 12: Mar 5–9 have no food logged, so fewer than 3 of the 7 days before were fully logged. '
    + 'It moves in small steps at first and picks up as the week fills in: 6 of the 7 days before today are fully logged now.');

  // today's weigh-in still to come: the note stays (the newest day only waits for it)
  store.deleteWeight(day(15));
  assert.equal(on(day(15)).hold, 'weight');
  assert.equal(expStatus().hold, null);
  assert.equal(expResumedText().title, 'Updating again since Mar 13');

  // it stays for a week from the day it resumed, then goes
  goTo(18);
  store.addEntries(range(day(15), day(17)).map((d) => meal(d, 2000)));
  assert.match(expResumedText().text, /all 7 days before today are fully logged now\.$/);
  const withGap = on(day(18)).value;
  goTo(19);
  store.addEntries([meal(day(18), 2000)]);
  assert.equal(expStatus().resumed, null);
  assert.equal(expResumedText(), null);

  // logging the missing days after the fact undoes the hold: the series is always worked out from the whole log
  store.addEntries(range(day(4), day(8)).map((d) => meal(d, 2000)));
  assert.ok(values().filter((p) => p.date > D).every((p) => !p.hold), 'no held day left');
  assert.ok(on(day(18)).value !== withGap, 'and the days of the gap now count');
});

test('store: a one-day hold, and a partly logged day behind it, are worded as such', async () => {
  const D = '2030-03-01';
  const day = (n) => addDays(D, n);
  await fresh(D);
  await store.applyImport({ sheets: workbook(D) });
  clock(day(9)); store.refreshIfDayChanged();
  store.setWeights(range(day(1), day(9)).map((date, k) => ({ date, lb: 177 - 0.05 * k, src: 'ghealth' })));
  // two logged days, four without food, then logging again: only the first day back sees two logged days
  store.addEntries([1, 2, 7, 8].map((n) => meal(day(n), 2000)));
  assert.deepEqual(values().filter((p) => p.date > D).map((p) => p.hold), [null, null, null, null, null, null, 'food', null, null]);
  // the export day counts as partly logged, and it is one of the seven days behind the hold
  assert.deepEqual(expStatus().resumed, { from: day(7), to: day(7), since: day(8), gap: { none: range(day(3), day(6)), partial: [D] } });
  assert.match(expResumedText().text, /^It was on hold on Mar 8: Mar 4–7 have no food logged and Mar 1 is marked as partly logged, so fewer than 3 of the 7 days before were fully logged\./);
  assert.equal(expResumedText().title, 'Updating again since Mar 9');
});

test('store: no note when nothing was held lately', async () => {
  await fresh('2030-01-20');
  store.setWeights(range('2030-01-01', '2030-01-20').map((date, k) => ({ date, lb: 180 - 0.05 * k, src: 'app' })));
  store.addEntries(range('2030-01-01', '2030-01-19').map((d) => meal(d, 2000)));
  // the first days of a new log are held for lack of food too, but that was more than a week ago
  assert.deepEqual(values().slice(0, 4).map((p) => p.hold), ['food', 'food', 'food', null]);
  assert.equal(expStatus().hold, null);
  assert.equal(expStatus().resumed, null);
  assert.equal(expResumedText(), null);
  // a hold for a missing weigh-in is not a food hold that ended
  await fresh('2030-01-20');
  store.setWeights(range('2030-01-01', '2030-01-17').map((date, k) => ({ date, lb: 180 - 0.05 * k, src: 'app' })));
  store.addEntries(range('2030-01-01', '2030-01-19').map((d) => meal(d, 2000)));
  assert.equal(expStatus().hold, 'weight');
  assert.equal(expResumedText(), null);
  store.setWeight('2030-01-20', 179);
  assert.equal(expStatus().hold, null);
  assert.equal(expResumedText(), null);
});

test('store: importing a newer export brings the days since the last one across', async () => {
  const D = '2030-03-01', D2 = addDays(D, 15);
  await fresh(D);
  await store.applyImport({ sheets: workbook(D) });
  clock(D2);
  store.refreshIfDayChanged();
  // what the app holds by then: synced weigh-ins, one weight typed by hand, one meal logged here
  store.setWeights(range(addDays(D, 1), D2).map((date, k) => ({ date, lb: 177 - 0.05 * k, src: 'ghealth' })));
  store.setWeight(addDays(D, 3), 190, { src: 'app' });
  store.addEntries([meal(addDays(D, 2), 400)]);
  assert.equal(expStatus().hold, 'food');
  assert.deepEqual(store.importOverlap(), { doubled: [], masked: [] });

  const result = await store.applyImport({ sheets: workbook(D2) });
  assert.equal(result.through, D2);
  assert.equal(expStatus().hold, null);
  assert.equal(expHoldText(), null);
  // the export's own figures are used up to its last day
  const sheet = new Map(workbook(D2).Expenditure.slice(1));
  for (const p of values().filter((x) => x.date > D)) assert.equal(p.value, sheet.get(p.date));
  assert.equal(store.totalsOn(addDays(D, 5)).n.kcal, 2300);
  assert.equal(store.isPartial(D), false, 'the day of the first export is a whole day in the newer one');
  assert.equal(store.isPartial(D2), true, 'the day of the newer export is still in progress');

  // synced weigh-ins give way to the export, the weight typed by hand stays: now and after a restart
  assert.equal(store.state.weights.get(addDays(D, 1)).src, undefined);
  assert.deepEqual({ lb: store.state.weights.get(addDays(D, 3)).lb, src: store.state.weights.get(addDays(D, 3)).src }, { lb: 190, src: 'app' });
  assert.equal(result.weights, 59, 'every weigh-in of the export but the one typed over');
  await store.load();
  assert.deepEqual({ lb: store.state.weights.get(addDays(D, 3)).lb, src: store.state.weights.get(addDays(D, 3)).src }, { lb: 190, src: 'app' });
  assert.equal(store.state.weights.get(addDays(D, 1)).src, undefined);

  // The workbook has only a total for the day with a meal logged here, and that meal stands in its place.
  // This is reported, so the meal can be removed if the export has the whole day.
  assert.deepEqual(result.overlap, { doubled: [], masked: [addDays(D, 2)] });
  assert.equal(store.totalsOn(addDays(D, 2)).n.kcal, 400);
  store.deleteEntry([...store.state.entries.values()].find((e) => e.date === addDays(D, 2)).id);
  assert.equal(store.totalsOn(addDays(D, 2)).n.kcal, 2300);
  assert.deepEqual(store.importOverlap(), { doubled: [], masked: [] });
});

/** Food-log rows as the export's CSV has them: three meals a day, or one on a day still in progress. */
function foodRows(from, to, { partial = null } = {}) {
  const rows = [];
  for (const date of range(from, to)) {
    const meals = date === partial ? [['8:00 AM', 'Breakfast', 500]] : [['8:00 AM', 'Breakfast', 500], ['1:00 PM', 'Lunch', 800], ['7:00 PM', 'Dinner', 1000]];
    for (const [time, name, kcal] of meals) {
      rows.push({ Date: date, Time: time, 'Food Name': name, 'Serving Size': 'serving', 'Serving Qty': '1', 'Calories (kcal)': String(kcal), 'Protein (g)': '40', 'Fat (g)': '20', 'Carbs (g)': '80' });
    }
  }
  return rows;
}

test('store: a newer food log on its own brings the food across and the estimate works from it', async () => {
  const D = '2030-03-01', D2 = addDays(D, 15);
  await fresh(D);
  await store.applyImport({ sheets: workbook(D), csvRows: foodRows(addDays(D, -20), D, { partial: D }) });
  assert.equal(store.state.meta.csvThrough, D);
  assert.equal(store.totalsOn(D).n.kcal, 700, 'the workbook has the exact total for its last, unfinished day');
  assert.equal(store.isPartial(D), true);

  clock(D2);
  store.refreshIfDayChanged();
  store.setWeights(range(addDays(D, 1), D2).map((date, k) => ({ date, lb: 177 - 0.05 * k, src: 'ghealth' })));
  store.addEntries([meal(addDays(D, 2), 400)]);
  assert.equal(expStatus().hold, 'food');

  // the food log is exported again a fortnight later, part-way through the day, and imported on its own
  const result = await store.applyImport({ csvRows: foodRows(addDays(D, -20), D2, { partial: D2 }) });
  assert.deepEqual({ exp: store.state.meta.expThrough, csv: store.state.meta.csvThrough, food: result.foodThrough }, { exp: D, csv: D2, food: D2 });
  assert.deepEqual(store.importReach(), { book: D, food: D2, latest: D2 });
  // the day of the first export is a whole day now: the newer log wins over the old half-day total
  assert.equal(store.totalsOn(D).n.kcal, 2300);
  assert.equal(store.isPartial(D), false);
  assert.equal(store.isPartial(D2), true, 'the newer export day is the one still in progress');
  assert.equal(store.totalsOn(addDays(D, -5)).n.kcal, 2300);
  // the estimate is the app's own from the day after the workbook, and it moves on every day
  const after = values().filter((p) => p.date > D);
  assert.ok(after.every((p) => p.hold === null));
  assert.equal(new Set(after.map((p) => p.value)).size, after.length);
  assert.equal(expStatus().hold, null);
  // the day that has a meal from both sides is listed as possibly doubled
  assert.deepEqual(result.overlap, { doubled: [addDays(D, 2)], masked: [] });
  assert.equal(store.totalsOn(addDays(D, 2)).n.kcal, 2700);

  // the same import again does not bring up days from before the previous one
  const again = await store.applyImport({ csvRows: foodRows(addDays(D, -20), D2, { partial: D2 }) });
  assert.deepEqual(again.overlap, { doubled: [], masked: [] }, 'the day was already pointed out last time');
  assert.deepEqual(store.importOverlap(), { doubled: [addDays(D, 2)], masked: [] });
});

test('store: a food log exported before the first meal of the day ends on a whole day', async () => {
  const D = '2030-03-01';
  await fresh(D);
  await store.applyImport({ sheets: workbook(D), csvRows: foodRows(addDays(D, -20), D, { partial: D }) });
  clock(addDays(D, 16));
  store.refreshIfDayChanged();
  // exported on the morning of day 16, the last day with food in it is day 15 and it is complete
  await store.applyImport({ csvRows: foodRows(addDays(D, -20), addDays(D, 15)), exportDay: addDays(D, 16) });
  assert.equal(store.state.meta.csvThrough, addDays(D, 16));
  assert.equal(store.isPartial(addDays(D, 15)), false);
  // without the day from the file name, the last day with food is taken to be the unfinished one
  await store.applyImport({ csvRows: foodRows(addDays(D, -20), addDays(D, 15)) });
  assert.equal(store.state.meta.csvThrough, addDays(D, 15));
  assert.equal(store.isPartial(addDays(D, 15)), true);
  // a day named before the food it holds cannot be right and is ignored
  await store.applyImport({ csvRows: foodRows(addDays(D, -20), addDays(D, 15)), exportDay: addDays(D, 9) });
  assert.equal(store.state.meta.csvThrough, addDays(D, 15));
});

test('store: a newer workbook on its own completes the last day of an older food log', async () => {
  const D = '2030-03-01', D2 = addDays(D, 15);
  await fresh(D);
  await store.applyImport({ sheets: workbook(D), csvRows: foodRows(addDays(D, -20), D, { partial: D }) });
  clock(D2);
  store.refreshIfDayChanged();
  await store.applyImport({ sheets: workbook(D2) });
  assert.deepEqual({ exp: store.state.meta.expThrough, csv: store.state.meta.csvThrough }, { exp: D2, csv: D });
  assert.deepEqual(store.importReach(), { book: D2, food: D, latest: D2 });
  // the old log lists one meal for that day; the newer workbook knows the whole day
  assert.equal(store.entriesOn(D).length, 1);
  assert.equal(store.totalsOn(D).n.kcal, 2300);
  assert.equal(store.isPartial(D), false);
  assert.equal(store.isPartial(D2), true);
  assert.equal(store.totalsOn(addDays(D, 7)).n.kcal, 2300, 'days after the old log come from the workbook');
});
