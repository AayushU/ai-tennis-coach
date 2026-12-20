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
const { expStatus, expHoldText } = await import('../js/lib/insights.js');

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
