// App state: an in-memory mirror of IndexedDB plus memoised derived series
// (daily totals, trend weight, expenditure, targets). UI subscribes and re-renders on change.

import * as db from './db.js';
import { addDays, diffDays, dowMon, today as todayStr, range } from './dates.js';
import { addInto, tidy } from './nutrients.js';
import { nameKey, uid } from './foodmodel.js';
import { computeTrend } from './algo/trend.js';
import { computeExpenditure, initialExpenditureEstimate } from './algo/expenditure.js';
import { importFoodLog, importWorkbook, brandMapFromHistory } from './importer.js';

export const DEFAULT_SETTINGS = {
  units: 'lb',
  profile: { sex: 'male', birthday: null, heightCm: 178, activity: 'Mostly Sedentary' },
  checkinDow: 0, // Monday-based index of the weekly check-in day (0 = Monday)
  fdcKey: '',
  nutritionMode: 'consumed',
  onlineSearch: true,
};

export const state = {
  ready: false,
  settings: structuredCloneSafe(DEFAULT_SETTINGS),
  foods: new Map(),      // id -> food (personal library: history, custom, recipes, cached online foods)
  entries: new Map(),    // id -> entry
  weights: new Map(),    // date -> {date, lb}
  programs: [],          // sorted by startDate
  goals: [],             // sorted by startDate
  metrics: [],
  imp: { trend: {}, expenditure: {}, daily: {}, steps: {}, counts: {}, partial: {} }, // imported series (+ partial-day flags)
  suggestions: [],       // food names known from history without nutrition data
  // csvThrough: the day the imported food log was exported on (expThrough is that day for the workbook)
  meta: { trendThrough: null, expThrough: null, dirtyTrend: null, dirtyExp: null, csvThrough: null },
};

function structuredCloneSafe(o) { return JSON.parse(JSON.stringify(o)); }

let version = 0;
const subs = new Set();
export function subscribe(fn) { subs.add(fn); return () => subs.delete(fn); }
export function getVersion() { return version; }
let cacheDay = null; // the calendar day the memoised series below were built for
function changed() { version++; cache.clear(); cacheDay = todayStr(); for (const fn of subs) fn(version); }
/**
 * The derived series all end at "today". When the calendar day rolls over while the app stays open
 * (a phone keeps it alive for days) nothing in the data has changed, so rebuild them here.
 */
export function refreshIfDayChanged() {
  if (!state.ready || cacheDay === todayStr()) return false;
  changed();
  return true;
}

// ---------- loading ----------
export async function load() {
  await db.openDb();
  const [kv, foods, entries, weights, programs, goals, metrics] = await Promise.all(
    ['kv', 'foods', 'entries', 'weights', 'programs', 'goals', 'metrics'].map((s) => db.getAll(s)));
  const k = Object.fromEntries(kv.map((r) => [r.key, r.value]));
  state.settings = { ...structuredCloneSafe(DEFAULT_SETTINGS), ...(k.settings || {}) };
  state.settings.profile = { ...DEFAULT_SETTINGS.profile, ...((k.settings || {}).profile || {}) };
  state.imp = { trend: k['imp.trend'] || {}, expenditure: k['imp.expenditure'] || {}, daily: k['imp.daily'] || {}, steps: k['imp.steps'] || {}, counts: k['imp.counts'] || {}, partial: k['imp.partial'] || {} };
  state.suggestions = k.suggestions || [];
  state.meta = { ...state.meta, ...(k.meta || {}) };
  state.foods = new Map(foods.map((f) => [f.id, f]));
  state.entries = new Map(entries.map((e) => [e.id, e]));
  state.weights = new Map(weights.map((w) => [w.date, w]));
  state.programs = programs.sort(byStart);
  state.goals = goals.sort(byStart);
  state.metrics = metrics;
  state.ready = true;
  changed();
}
const byStart = (a, b) => (a.startDate < b.startDate ? -1 : a.startDate > b.startDate ? 1 : 0);

export function isEmpty() { return !state.entries.size && !state.weights.size && !state.programs.length; }

// ---------- derived data (memoised per state version) ----------
const cache = new Map();
function memo(key, fn) { if (!cache.has(key)) cache.set(key, fn()); return cache.get(key); }

/** Map(date -> entries[] sorted by time). */
export function entriesByDate() {
  return memo('ebd', () => {
    const m = new Map();
    for (const e of state.entries.values()) { let a = m.get(e.date); if (!a) m.set(e.date, (a = [])); a.push(e); }
    for (const a of m.values()) a.sort((x, y) => (x.time < y.time ? -1 : x.time > y.time ? 1 : (x.ord || 0) - (y.ord || 0) || (x.id < y.id ? -1 : 1)));
    return m;
  });
}
export function entriesOn(date) { return entriesByDate().get(date) || []; }

/** Map(date -> {n: nutrient totals, logged: bool}). Falls back to imported daily totals. */
export function totalsByDate() {
  return memo('tbd', () => {
    const m = new Map();
    const counts = state.imp.counts || {};
    // The workbook was exported part-way through its last day. A food log imported after it knows
    // that day better than the workbook's total for it does.
    const { csvThrough, expThrough } = state.meta;
    const stale = csvThrough && expThrough && csvThrough > expThrough ? expThrough : null;
    for (const [date, list] of entriesByDate()) {
      const n = {};
      let pristine = counts[date] === list.length;
      for (const e of list) { addInto(n, e.n); if (e.src !== 'import' || e.edited) pristine = false; }
      // The export rounds each logged item; its per-day sheet holds the exact day totals. Use those
      // for days whose imported entries are untouched so historic days match the source app exactly.
      const daily = pristine && date !== stale ? state.imp.daily[date] : null;
      m.set(date, { n: daily ? { ...n, ...daily } : n, logged: true, pristine });
    }
    for (const date in state.imp.daily) if (!m.has(date)) m.set(date, { n: state.imp.daily[date], logged: true, imported: true, pristine: true });
    return m;
  });
}
const EMPTY = Object.freeze({ n: Object.freeze({}), logged: false });
export function totalsOn(date) { return totalsByDate().get(date) || EMPTY; }
export function kcalOn(date) { const t = totalsByDate().get(date); return t ? t.n.kcal || 0 : null; }

export function sortedWeights() {
  return memo('sw', () => [...state.weights.values()].sort((a, b) => (a.date < b.date ? -1 : 1)));
}

/** Trend weight for every day: imported history where available, our algorithm from there on. */
export function trendSeries() {
  return memo('trend', () => {
    const weights = sortedWeights();
    const end = todayStr();
    const imp = state.imp.trend;
    const through = state.meta.trendThrough;
    let out = [];
    if (through && imp[through] != null) {
      // Keep imported values up to (but not including) the first day we must recompute.
      let from = addDays(through, 1);
      if (state.meta.dirtyTrend && state.meta.dirtyTrend < from) from = state.meta.dirtyTrend;
      const dates = Object.keys(imp).sort();
      for (const d of dates) { if (d >= from) break; out.push({ date: d, value: imp[d] }); }
      if (out.length) {
        const seed = out[out.length - 1];
        // Every weigh-in goes in, also those up to the seed: the first gap after it is filled in
        // from the last weigh-in before it, and days after the latest weigh-in ease towards it.
        if (seed.date < end) out = out.concat(computeTrend(weights, { endDate: end, seed }));
      } else out = computeTrend(weights, { endDate: end });
    } else if (weights.length) out = computeTrend(weights, { endDate: end });
    const map = new Map(out.map((p) => [p.date, p.value]));
    return { list: out, map };
  });
}
export function trendOn(date) {
  const t = trendSeries();
  if (t.map.has(date)) return t.map.get(date);
  if (!t.list.length) return null;
  if (date > t.list[t.list.length - 1].date) return t.list[t.list.length - 1].value;
  return t.list[0].value;
}
export function currentTrend() { const l = trendSeries().list; return l.length ? l[l.length - 1].value : null; }

export function ageYears() {
  const b = state.settings.profile.birthday;
  return b ? Math.floor(diffDays(b, todayStr()) / 365.25) : 30;
}

/** Expenditure (TDEE) for every day, with a flux range. */
export function expenditureSeries() {
  return memo('exp', () => {
    const end = todayStr();
    const trend = trendSeries();
    const totals = totalsByDate();
    const imp = state.imp.expenditure;
    const through = state.meta.expThrough;
    let out = [];
    const firstData = (() => {
      let d = trend.list.length ? trend.list[0].date : null;
      for (const k of totals.keys()) if (!d || k < d) d = k;
      return d;
    })();
    if (!firstData) return { list: [], map: new Map() };
    // A day's trend is settled once there is a weigh-in on or after it; later days (and days before
    // the first weigh-in) wait, so the estimate never runs on a carried-forward weight.
    const ws = sortedWeights();
    const firstW = ws.length ? ws[0].date : null, lastW = ws.length ? ws[ws.length - 1].date : null;
    const mkDays = (from) => range(from, end).map((date) => ({
      date,
      kcal: totals.has(date) && !isPartial(date) ? totals.get(date).n.kcal || null : null,
      trend: firstW && date >= firstW && date <= lastW ? trendOn(date) : null,
    }));
    const p = state.settings.profile;
    const initial = () => initialExpenditureEstimate({
      sex: p.sex, ageYears: ageYears(), heightCm: p.heightCm || 175, weightLb: trendOn(firstData) || 165, activity: p.activity,
    });
    if (through && imp[through] != null) {
      let from = addDays(through, 1);
      if (state.meta.dirtyExp && state.meta.dirtyExp < from) from = state.meta.dirtyExp;
      const dates = Object.keys(imp).sort();
      for (const d of dates) { if (d >= from) break; out.push({ date: d, value: imp[d] }); }
      if (out.length) {
        const seed = out[out.length - 1];
        if (seed.date < end) {
          // Give the algorithm its look-back window, then keep only the days after the seed.
          const warm = addDays(seed.date, -60) > firstData ? addDays(seed.date, -60) : firstData;
          const days = mkDays(warm);
          const computed = computeExpenditure(days, { initial: seed.value, seed: { date: seed.date, value: seed.value }, today: end });
          out = out.concat(computed.filter((x) => x.date > seed.date));
        }
      }
    }
    if (!out.length) out = computeExpenditure(mkDays(firstData), { initial: initial(), today: end });
    // Imported history has no flux range: borrow the width our own model gives for those days.
    if (out.some((x) => x.low == null)) {
      const free = new Map(computeExpenditure(mkDays(firstData), { initial: out[0].value, today: end }).map((x) => [x.date, x]));
      for (const x of out) {
        if (x.low != null) continue;
        const f = free.get(x.date);
        x.low = x.value - (f ? f.value - f.low : 38); x.high = x.value + (f ? f.high - f.value : 42);
      }
    }
    // The flux range is an uncertainty ribbon; ease its width from day to day so it reads as one.
    let lo = null, hi = null;
    for (const x of out) {
      const dl = x.value - x.low, dh = x.high - x.value;
      lo = lo == null ? dl : lo + 0.15 * (dl - lo); hi = hi == null ? dh : hi + 0.15 * (dh - hi);
      x.low = x.value - lo; x.high = x.value + hi;
    }
    return { list: out, map: new Map(out.map((x) => [x.date, x])) };
  });
}
export function expenditureOn(date) {
  const s = expenditureSeries();
  const x = s.map.get(date);
  if (x) return x.value;
  if (!s.list.length) return null;
  return date > s.list[s.list.length - 1].date ? s.list[s.list.length - 1].value : s.list[0].value;
}
export function currentExpenditure() { const l = expenditureSeries().list; return l.length ? l[l.length - 1].value : null; }

export function programOn(date) {
  let p = null;
  for (const g of state.programs) { if (g.startDate <= date) p = g; else break; }
  return p || state.programs[0] || null;
}
export function currentProgram() { return programOn(todayStr()); }
/** Targets {calories, protein, fat, carbs} for a date (null when no program). */
export function targetsOn(date) {
  const p = programOn(date);
  return p ? p.days[dowMon(date)] : null;
}
export function activeGoal() { return [...state.goals].reverse().find((g) => g.status === 'active') || null; }

/** Days until the next weekly check-in (0 = due today or overdue). */
export function checkinStatus() {
  const t = todayStr();
  const p = currentProgram();
  const dow = state.settings.checkinDow;
  let next = t;
  while (dowMon(next) !== dow) next = addDays(next, 1);
  const lastStart = p ? p.startDate : null;
  const dueToday = dowMon(t) === dow && (!lastStart || lastStart < t);
  const overdue = lastStart ? diffDays(lastStart, t) >= 7 : false;
  const due = dueToday || overdue;
  const daysUntil = due ? 0 : diffDays(t, next) || 7;
  return { due, daysUntil, next: due ? t : next, lastStart };
}

// ---------- mutations ----------
function markDirty(date) {
  const m = state.meta;
  let touched = false;
  if (m.trendThrough && date <= m.trendThrough && (!m.dirtyTrend || date < m.dirtyTrend)) { m.dirtyTrend = date; touched = true; }
  if (m.expThrough && date <= m.expThrough && (!m.dirtyExp || date < m.dirtyExp)) { m.dirtyExp = date; touched = true; }
  if (touched) db.kvSet('meta', m);
}
/**
 * The day the newest imported food was exported on. A workbook says so itself (its series end on that
 * day); a food log imported on its own after it is newer.
 */
function foodExportDay() {
  const m = state.meta;
  return m.csvThrough && (!m.expThrough || m.csvThrough > m.expThrough) ? m.csvThrough : m.expThrough;
}
/** How far the imports reach: `book` the workbook's series, `food` the food log's items, `latest` the later of the two. */
export function importReach() {
  return { book: state.meta.expThrough || null, food: state.meta.csvThrough || null, latest: foodExportDay() || null };
}
/**
 * The day an export was made is the last day in it and was still in progress, so its imported food is
 * only part of the day. It counts as partly logged until something is added or changed on it here.
 */
function isUntouchedExportDay(date) {
  if (!date || date !== foodExportDay()) return false;
  const t = totalsByDate().get(date);
  return !!t && !!t.pristine;
}
/** Partly logged days are left out of the expenditure estimate. A stored flag (true or false) wins over the default. */
export function isPartial(date) {
  const p = state.imp.partial || {};
  if (typeof p[date] === 'boolean') return p[date];
  return isUntouchedExportDay(date);
}
/** Flag a day as only partly logged (or as fully logged again). */
export function setPartial(date, on) {
  const p = { ...(state.imp.partial || {}) };
  if (on) p[date] = true;
  else if (isUntouchedExportDay(date)) p[date] = false; // an explicit "this day is complete"
  else delete p[date];
  state.imp.partial = p;
  db.kvSet('imp.partial', p);
  markExpDirty(date);
  changed();
}
function markExpDirty(date) {
  const m = state.meta;
  if (m.expThrough && date <= m.expThrough && (!m.dirtyExp || date < m.dirtyExp)) { m.dirtyExp = date; db.kvSet('meta', m); }
}

export function addEntries(list) {
  for (const e of list) { state.entries.set(e.id, e); markExpDirty(e.date); }
  db.bulkPut('entries', list);
  changed();
}
export function updateEntry(e) { state.entries.set(e.id, e); markExpDirty(e.date); db.put('entries', e); changed(); }
export function deleteEntry(id) {
  const e = state.entries.get(id);
  if (!e) return;
  state.entries.delete(id); markExpDirty(e.date); db.del('entries', id); changed();
}

export function setWeight(date, lb, extra = {}) {
  const w = { date, lb: Math.round(lb * 100) / 100, ...extra };
  state.weights.set(date, w); markDirty(date); db.put('weights', w); changed();
}
export function deleteWeight(date) { state.weights.delete(date); markDirty(date); db.del('weights', date); changed(); }
/** Write several weigh-ins at once (health sync): one save, one re-render. Each item is {date, lb, ...extra}. */
export function setWeights(list) {
  if (!list.length) return;
  const rows = list.map((w) => ({ ...w, lb: Math.round(w.lb * 100) / 100 }));
  for (const w of rows) { state.weights.set(w.date, w); markDirty(w.date); }
  db.bulkPut('weights', rows); changed();
}

export function saveFood(food, { silent = false } = {}) {
  state.foods.set(food.id, food); db.put('foods', food);
  if (!silent) changed();
}
export function deleteFood(id) { state.foods.delete(id); db.del('foods', id); changed(); }
/** Record that a food was logged: keeps it in the personal library and feeds search ranking. */
export function touchFood(food, idx, qty, stamp) {
  const f = { ...(state.foods.get(food.id) || food) };
  f.count = (f.count || 0) + 1;
  f.lastUsed = stamp;
  f.def = idx; f.defQty = qty;
  saveFood(f, { silent: true });
}
export function foodByBarcode(code) {
  const norm = (c) => String(c || '').replace(/^0+/, '');
  const key = norm(code);
  if (!key) return null;
  for (const f of state.foods.values()) if (f.barcode && norm(f.barcode) === key) return f;
  return null;
}

export function saveProgram(p) {
  const i = state.programs.findIndex((x) => x.id === p.id);
  if (i >= 0) state.programs[i] = p; else state.programs.push(p);
  state.programs.sort(byStart); db.put('programs', p); changed();
}
export function saveGoal(g) {
  const i = state.goals.findIndex((x) => x.id === g.id);
  if (i >= 0) state.goals[i] = g; else state.goals.push(g);
  state.goals.sort(byStart); db.put('goals', g); changed();
}
export function deleteGoal(id) { state.goals = state.goals.filter((g) => g.id !== id); db.del('goals', id); changed(); }
export function updateSettings(patch) {
  state.settings = { ...state.settings, ...patch, profile: { ...state.settings.profile, ...(patch.profile || {}) } };
  db.kvSet('settings', state.settings); changed();
}
export function newId(p) { return uid(p); }

// ---------- import / backup ----------
/**
 * Apply parsed export files. `csvRows`: food-log rows (objects); `sheets`: workbook sheets. Either may be null.
 * Imported records replace earlier imported records; anything logged in this app is kept.
 * `exportDay` (optional) is the day the food log was exported on, when the caller knows it; otherwise
 * its last day with food stands in.
 */
export async function applyImport({ csvRows, sheets, exportDay = null }) {
  const result = { entries: 0, foods: 0, weights: 0, programs: 0, goals: 0 };
  const before = foodExportDay();
  let wb = null;
  if (sheets) {
    wb = importWorkbook(sheets);
    // A weight typed in here stays, in memory and in the database alike; everything else follows the export.
    const put = wb.weights.filter((w) => !state.weights.has(w.date) || state.weights.get(w.date).src !== 'app');
    for (const w of put) state.weights.set(w.date, w);
    await db.bulkPut('weights', put);
    result.weights = put.length;

    state.imp = { trend: wb.trend, expenditure: wb.expenditure, daily: wb.daily, steps: wb.steps, counts: state.imp.counts || {}, partial: { ...(state.imp.partial || {}), ...wb.partial } };
    const last = (o) => Object.keys(o).sort().pop() || null;
    state.meta = { trendThrough: last(wb.trend), expThrough: last(wb.expenditure), dirtyTrend: null, dirtyExp: null, csvThrough: state.meta.csvThrough || null };
    await db.bulkPut('kv', [
      { key: 'imp.trend', value: wb.trend }, { key: 'imp.expenditure', value: wb.expenditure },
      { key: 'imp.daily', value: wb.daily }, { key: 'imp.steps', value: wb.steps }, { key: 'imp.partial', value: state.imp.partial }, { key: 'meta', value: state.meta },
    ]);

    const oldP = state.programs.filter((p) => p.src === 'import').map((p) => p.id);
    await db.bulkDel('programs', oldP);
    state.programs = state.programs.filter((p) => p.src !== 'import').concat(wb.programs).sort(byStart);
    await db.bulkPut('programs', wb.programs);
    result.programs = wb.programs.length;

    const oldG = state.goals.filter((g) => g.src === 'import').map((g) => g.id);
    await db.bulkDel('goals', oldG);
    state.goals = state.goals.filter((g) => g.src !== 'import').concat(wb.goals).sort(byStart);
    await db.bulkPut('goals', wb.goals);
    result.goals = wb.goals.length;

    state.metrics = wb.metrics; await db.clear('metrics'); await db.bulkPut('metrics', wb.metrics);

    const patch = {};
    if (wb.profile) patch.profile = { ...state.settings.profile, ...Object.fromEntries(Object.entries(wb.profile).filter(([, v]) => v != null)) };
    if (wb.programs.length) patch.checkinDow = dowMon(wb.programs[wb.programs.length - 1].startDate);
    state.settings = { ...state.settings, ...patch };
    await db.kvSet('settings', state.settings);

    state.suggestions = wb.historyNames; await db.kvSet('suggestions', wb.historyNames);
  }
  if (csvRows) {
    const brandMap = brandMapFromHistory(state.suggestions || []);
    const fl = importFoodLog(csvRows, brandMap);
    const old = [...state.entries.values()].filter((e) => e.src === 'import').map((e) => e.id);
    for (const id of old) state.entries.delete(id);
    await db.bulkDel('entries', old);
    for (const e of fl.entries) state.entries.set(e.id, e);
    await db.bulkPut('entries', fl.entries);
    result.entries = fl.entries.length;
    const counts = {};
    for (const e of fl.entries) counts[e.date] = (counts[e.date] || 0) + 1;
    state.imp.counts = counts;
    await db.kvSet('imp.counts', counts);
    const lastDay = Object.keys(counts).sort().pop() || null;
    state.meta = { ...state.meta, csvThrough: exportDay && (!lastDay || exportDay >= lastDay) ? exportDay : lastDay };
    await db.kvSet('meta', state.meta);
    const put = [];
    for (const f of fl.foods) {
      const prev = state.foods.get(f.id);
      // keep user edits (custom flag / barcode) but refresh nutrition + usage from the log
      const merged = prev ? { ...f, ...(prev.barcode ? { barcode: prev.barcode } : {}), ...(prev.edited ? { n: prev.n, servings: prev.servings, name: prev.name, edited: true } : {}) } : f;
      state.foods.set(f.id, merged); put.push(merged);
    }
    await db.bulkPut('foods', put);
    result.foods = put.length;
  }
  if (wb) {
    const names = new Set([...state.foods.values()].map((f) => nameKey(f.name)));
    const custom = new Set(wb.customNames.map(nameKey));
    const put = [];
    for (const f of wb.foods) {
      if (names.has(nameKey(f.name))) continue;
      names.add(nameKey(f.name)); state.foods.set(f.id, f); put.push(f);
    }
    for (const f of state.foods.values()) if (custom.has(nameKey(f.name)) && !f.custom) { f.custom = true; put.push(f); }
    await db.bulkPut('foods', put);
  }
  // report the size of the personal library, which is what the Foods screen shows
  result.foods = state.foods.size;
  result.through = state.meta.expThrough || null;
  result.foodThrough = foodExportDay() || null;
  result.overlap = importOverlap(before);
  changed();
  return result;
}
/**
 * Days that hold food from both sides, the export and what was logged here, from `since` on (the day
 * the previous import reached, so that days sorted out earlier are not brought up again).
 * `doubled`: the export lists its own items for the day, so a meal logged in both places counts twice.
 * `masked`: the export only has a total for the day, and what was logged here stands in its place.
 */
export function importOverlap(since = null) {
  const counts = state.imp.counts || {}, daily = state.imp.daily || {};
  const doubled = new Set(), masked = new Set();
  for (const e of state.entries.values()) {
    if (e.src === 'import' || (since && e.date < since)) continue;
    if (counts[e.date]) doubled.add(e.date);
    else if (daily[e.date] && daily[e.date].kcal > 0) masked.add(e.date);
  }
  return { doubled: [...doubled].sort(), masked: [...masked].sort() };
}

export async function exportBackup() {
  return {
    app: 'macros', version: 1, exportedAt: new Date().toISOString(),
    settings: state.settings, meta: state.meta, imp: state.imp, suggestions: state.suggestions,
    foods: [...state.foods.values()], entries: [...state.entries.values()], weights: [...state.weights.values()],
    programs: state.programs, goals: state.goals, metrics: state.metrics,
  };
}
export async function restoreBackup(b) {
  if (!b || b.app !== 'macros') throw new Error('This is not a backup file from this app.');
  for (const s of Object.keys(db.STORES)) await db.clear(s);
  await db.bulkPut('kv', [
    { key: 'settings', value: b.settings }, { key: 'meta', value: b.meta }, { key: 'suggestions', value: b.suggestions || [] },
    { key: 'imp.trend', value: b.imp?.trend || {} }, { key: 'imp.expenditure', value: b.imp?.expenditure || {} },
    { key: 'imp.daily', value: b.imp?.daily || {} }, { key: 'imp.steps', value: b.imp?.steps || {} },
    { key: 'imp.counts', value: b.imp?.counts || {} }, { key: 'imp.partial', value: b.imp?.partial || {} },
  ]);
  await db.bulkPut('foods', b.foods || []); await db.bulkPut('entries', b.entries || []); await db.bulkPut('weights', b.weights || []);
  await db.bulkPut('programs', b.programs || []); await db.bulkPut('goals', b.goals || []); await db.bulkPut('metrics', b.metrics || []);
  await load();
}
export async function wipeAll() {
  for (const s of Object.keys(db.STORES)) await db.clear(s);
  state.settings = structuredCloneSafe(DEFAULT_SETTINGS);
  state.meta = { trendThrough: null, expThrough: null, dirtyTrend: null, dirtyExp: null, csvThrough: null };
  await load();
}

export { tidy };
