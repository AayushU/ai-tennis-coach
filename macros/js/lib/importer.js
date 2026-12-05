// Importer for MacroFactor data exports:
//   - the granular food-log CSV  (Date, Time, Food Name, Serving Size, Serving Qty, Serving Weight (g), nutrients…)
//   - the "all data" XLSX workbook (Calories & Macros, Scale Weight, Weight Trend, Expenditure, Steps, …)
// Pure functions: they turn parsed rows into plain objects; store.js persists them.

import { BY_CSV, NUTRIENTS, tidy } from './nutrients.js';
import { parseAnyDate, parseTime } from './dates.js';
import { hashStr, nameKey, OZ } from './foodmodel.js';
import { toObjects } from './files.js';

const num = (v) => {
  if (v == null || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
};

function nutrientsFromRow(row) {
  const n = {};
  for (const key in row) {
    const def = BY_CSV[key];
    if (!def) continue;
    const v = num(row[key]);
    if (v != null) n[def.id] = v;
  }
  return n;
}

const VOLUME_UNITS = new Set(['ml', 'l', 'fl oz', 'floz', 'liter', 'litre']);
const WEIGHT_UNITS = { g: 1, gram: 1, grams: 1, oz: OZ, ounce: OZ, lb: 453.592, lbs: 453.592, kg: 1000 };

/**
 * Food-log CSV rows (array of objects) -> { entries, foods }.
 * `brandNames` (optional) maps a lower-cased food name to its "Name By Brand" display form.
 */
export function importFoodLog(rows, brandNames = new Map()) {
  const entries = [];
  const agg = new Map(); // nameKey -> { name, units: Map(label -> {...}), count, lastUsed, lastUnit }
  let idx = 0;
  for (const row of rows) {
    const date = parseAnyDate(row['Date']);
    const rawName = String(row['Food Name'] || '').trim();
    if (!date || !rawName) continue;
    const time = parseTime(row['Time']);
    const unit = String(row['Serving Size'] || 'serving').trim() || 'serving';
    const qty = num(row['Serving Qty']) ?? 1;
    const gPer = num(row['Serving Weight (g)']);
    const n = nutrientsFromRow(row);
    const key = nameKey(rawName);
    const name = brandNames.get(key) || rawName;
    const foodId = 'h:' + hashStr(key);
    const grams = gPer && qty ? Math.round(gPer * qty * 10) / 10 : null;
    entries.push({
      // The export lists same-minute items alphabetically; the app showed them the other way round.
      id: `imp-${date}-${idx}`, ord: -(idx++), date, time, foodId, name, unit, qty,
      ...(grams ? { grams } : {}), n: tidy(n), src: 'import',
    });

    let a = agg.get(key);
    if (!a) { a = { id: foodId, name, units: new Map(), count: 0, lastUsed: '', lastUnit: unit }; agg.set(key, a); }
    a.count++;
    const stamp = `${date} ${time}`;
    if (stamp >= a.lastUsed) { a.lastUsed = stamp; a.lastUnit = unit; }
    if (!(qty > 0)) continue;
    let u = a.units.get(unit);
    if (!u) { u = { label: unit, rows: [], count: 0, last: '', lastQty: qty, grams: gPer }; a.units.set(unit, u); }
    u.count++;
    if (stamp >= u.last) { u.last = stamp; u.lastQty = qty; if (gPer) u.grams = gPer; }
    u.rows.push({ stamp, qty, n });
  }

  const foods = [];
  for (const a of agg.values()) {
    if (!a.units.size) continue;
    // Per-unit nutrition: pool the most recent rows (Σ totals / Σ qty) to average out the export's rounding.
    for (const u of a.units.values()) {
      u.rows.sort((x, y) => (x.stamp < y.stamp ? 1 : -1));
      const recent = u.rows.slice(0, 5);
      const q = recent.reduce((s, r) => s + r.qty, 0);
      const per = {};
      for (const def of NUTRIENTS) {
        let sum = 0, any = false;
        for (const r of recent) { const v = r.n[def.id]; if (v != null) { sum += v; any = true; } }
        if (any) per[def.id] = sum / q;
      }
      u.per = per;
    }
    const base = a.units.get(a.lastUnit) || [...a.units.values()].sort((x, y) => y.count - x.count)[0];
    const servings = [];
    const push = (label, mult, grams) => {
      if (!(mult > 0) || servings.some((s) => s.label.toLowerCase() === label.toLowerCase())) return;
      servings.push({ label, mult, ...(grams ? { grams: Math.round(grams * 100) / 100 } : {}) });
    };
    push(base.label, 1, base.grams);
    const others = [...a.units.values()].filter((u) => u !== base).sort((x, y) => (x.last < y.last ? 1 : -1));
    for (const u of others) {
      let mult = null;
      if (base.per.kcal > 0 && u.per.kcal > 0) mult = u.per.kcal / base.per.kcal;
      else if (base.grams > 0 && u.grams > 0) mult = u.grams / base.grams;
      if (mult) push(u.label, mult, u.grams);
    }
    // Offer gram/ounce logging whenever the weight of the base unit is known.
    if (base.grams > 0 && !VOLUME_UNITS.has(base.label.toLowerCase())) {
      const wu = WEIGHT_UNITS[base.label.toLowerCase()];
      const g = wu || base.grams;
      push('g', 1 / g, 1);
      push('oz', OZ / g, OZ);
    }
    foods.push({
      id: a.id, source: 'history', name: a.name, brand: brandOf(a.name),
      n: tidy(base.per), servings, def: 0, defQty: base.lastQty || 1,
      count: a.count, lastUsed: a.lastUsed,
    });
  }
  return { entries, foods };
}

export function brandOf(name) {
  const i = name.lastIndexOf(' By ');
  return i > 0 ? name.slice(i + 4).trim() : '';
}

/** History sheet names ("X By Brand") -> Map(lowercase "x" -> "X By Brand") for unambiguous cases. */
export function brandMapFromHistory(names) {
  const map = new Map(), dup = new Set();
  for (const full of names) {
    const i = full.lastIndexOf(' By ');
    if (i <= 0) continue;
    const key = nameKey(full.slice(0, i));
    if (map.has(key) && map.get(key) !== full) dup.add(key); else map.set(key, full);
  }
  for (const k of dup) map.delete(k);
  return map;
}

const WEEKDAY_IDX = { monday: 0, tuesday: 1, wednesday: 2, thursday: 3, friday: 4, saturday: 5, sunday: 6 };

/** Workbook sheets ({name: rows[][]}) -> structured data. */
export function importWorkbook(sheets) {
  const sheet = (name) => toObjects(sheets[name] || []);
  const out = { summary: {} };

  // --- scale weight ---
  out.weights = [];
  for (const r of sheet('Scale Weight')) {
    const date = parseAnyDate(r['Date']);
    const lb = num(r['Weight (lb)']) ?? (num(r['Weight (kg)']) != null ? num(r['Weight (kg)']) * 2.2046226 : null);
    if (!date || lb == null) continue;
    const fat = num(r['Fat Percent']);
    out.weights.push({ date, lb, ...(fat != null ? { fatPct: fat } : {}) });
  }

  // --- simple date -> value series ---
  const series = (name, col, conv = (x) => x) => {
    const m = {};
    for (const r of sheet(name)) {
      const date = parseAnyDate(r['Date']);
      const keys = Object.keys(r);
      const v = num(r[col] ?? r[keys.find((k) => k !== 'Date' && k.startsWith(col.split(' ')[0]))]);
      if (date && v != null) m[date] = conv(v);
    }
    return m;
  };
  const trendInKg = (sheets['Weight Trend'] || [[]])[0].some((h) => /\(kg\)/i.test(String(h)));
  out.trend = trendInKg ? series('Weight Trend', 'Trend Weight (kg)', (x) => x * 2.2046226) : series('Weight Trend', 'Trend Weight (lb)');
  out.expenditure = series('Expenditure', 'Expenditure');
  out.steps = series('Steps', 'Steps');
  // days the user flagged as only partly logged: they are left out of the expenditure estimate
  out.partial = {};
  for (const r of sheet('Partial Logging')) {
    const d = parseAnyDate(r['Date']);
    if (d && /^y/i.test(String(r['Partial Logging'] || ''))) out.partial[d] = true;
  }

  // --- daily totals (used for days that have no granular food-log entries) ---
  out.daily = {};
  for (const name of ['Calories & Macros', 'Micronutrients']) {
    for (const r of sheet(name)) {
      const date = parseAnyDate(r['Date']);
      if (!date) continue;
      const n = nutrientsFromRow(r);
      if (Object.keys(n).length) out.daily[date] = { ...(out.daily[date] || {}), ...tidy(n) };
    }
  }

  // --- body metrics ---
  out.metrics = [];
  for (const r of sheet('Body Metrics')) {
    const date = parseAnyDate(r['Date']);
    if (!date) continue;
    const m = { date };
    for (const k in r) { if (k === 'Date') continue; const v = num(r[k]); if (v != null) m[k] = v; }
    if (Object.keys(m).length > 1) out.metrics.push(m);
  }

  // --- profile ---
  const p = sheet('User Profile')[0];
  if (p) {
    let h = num(p['Height (in)']) ?? num(p['Height (cm)']);
    // The export labels the column "in" but writes centimetres for metric-height users.
    const heightCm = h == null ? null : h > 100 ? h : h * 2.54;
    out.profile = {
      sex: /female/i.test(p['Sex'] || '') ? 'female' : /male/i.test(p['Sex'] || '') ? 'male' : null,
      birthday: parseAnyDate(p['Birthday']),
      heightCm,
      activity: p['Basic Activity Level'] || null,
      exercise: p['Exercise Sessions Per Week'] || null,
    };
  }

  // --- nutrition programs (one per check-in date; a row per weekday) ---
  const progs = new Map();
  for (const r of sheet('Nutrition Program Settings')) {
    const date = parseAnyDate(r['Program Update Date']);
    const wd = WEEKDAY_IDX[String(r['Program Weekday'] || '').toLowerCase()];
    if (!date || wd == null) continue;
    let g = progs.get(date);
    if (!g) {
      g = {
        id: 'p-' + date, startDate: date, type: 'coached', days: new Array(7).fill(null),
        expenditure: num(r['Expenditure (kcal)']), weightLb: num(r['Weight (lb)']),
        mode: r['Expenditure Calculation Mode'] || 'Dynamic', src: 'import',
      };
      progs.set(date, g);
    }
    g.days[wd] = {
      calories: num(r['Calories (kcal)']) || 0, protein: num(r['Protein (g)']) || 0,
      fat: num(r['Fat (g)']) || 0, carbs: num(r['Carbs (g)']) || 0,
    };
  }
  out.programs = [...progs.values()].sort((a, b) => (a.startDate < b.startDate ? -1 : 1));
  for (const g of out.programs) {
    const any = g.days.find(Boolean);
    g.days = g.days.map((d) => d || { ...any });
  }

  // --- weight goals ---
  out.goals = [];
  for (const r of sheet('Weight Goals')) {
    const startDate = parseAnyDate(r['Start Date']);
    if (!startDate) continue;
    const kind = String(r['Goal'] || '').toLowerCase();
    const type = kind.includes('loss') ? 'lose' : kind.includes('gain') ? 'gain' : 'maintain';
    const startLb = num(r['Starting Trend Weight (lb)']) ?? num(r['Starting Scale Weight (lb)']);
    // The export writes the weekly rate as (% of body weight) × 2.2046 — undo that.
    const pct = (num(r['Goal Rate per Week (%)']) || 0) / 2.2046226;
    out.goals.push({
      id: 'g-' + startDate, type, status: /progress/i.test(r['Status'] || '') ? 'active' : /^completed/i.test(r['Status'] || '') ? 'completed' : 'ended',
      startDate, endDate: parseAnyDate(r['End Date']),
      goalLb: num(r['Goal Weight (lb)']), ratePct: Math.round(pct * 100) / 100,
      startLb, endLb: num(r['Ending Trend Weight (lb)']) ?? num(r['Ending Scale Weight (lb)']), src: 'import',
    });
  }

  // --- recipes -> foods (per serving) ---
  out.foods = [];
  for (const r of sheet('Recipes')) {
    const name = String(r['Recipe Name'] || '').trim();
    if (!name) continue;
    const servingsN = num(r['Serving Qty']) || 1;
    const total = nutrientsFromRow(r);
    const per = {};
    for (const k in total) per[k] = total[k] / servingsN;
    const tw = num(r['Total Weight (g)']);
    out.foods.push({
      id: 'r:' + hashStr(nameKey(name)), source: 'recipe', name, brand: '',
      n: tidy(per), servings: [{ label: 'serving', mult: 1, ...(tw ? { grams: tw / servingsN } : {}) }], def: 0, defQty: 1,
      notes: [r['Description'], r['Ingredients']].filter(Boolean).join('\n\n'), recipeServings: servingsN,
    });
  }
  // --- custom foods (only rows that actually carry nutrition) ---
  out.customNames = [];
  for (const r of sheet('Custom Foods')) {
    const name = String(r['Food Name'] || '').trim();
    if (!name) continue;
    out.customNames.push(name);
    const n = nutrientsFromRow(r);
    if (n.kcal == null) continue;
    const qty = num(r['Serving Qty']) || 1;
    const per = {};
    for (const k in n) per[k] = n[k] / qty;
    const g = num(r['Serving Weight (g)']);
    out.foods.push({
      id: 'c:' + hashStr(nameKey(name)), source: 'custom', name, brand: '',
      n: tidy(per), servings: [{ label: String(r['Serving Size'] || 'serving'), mult: 1, ...(g ? { grams: g } : {}) }], def: 0, defQty: 1,
    });
  }

  out.historyNames = sheet('History').map((r) => String(r['Food Name'] || '').trim()).filter(Boolean);
  out.summary = {
    weights: out.weights.length, trendDays: Object.keys(out.trend).length, expenditureDays: Object.keys(out.expenditure).length,
    days: Object.keys(out.daily).length, steps: Object.keys(out.steps).length, programs: out.programs.length, goals: out.goals.length,
  };
  return out;
}
