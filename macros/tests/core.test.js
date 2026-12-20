// Unit tests for the file readers, the importer and the food model. All data here is made up.
import test from 'node:test';
import assert from 'node:assert/strict';

import { parseCsv, toObjects, exportDayFromName } from '../js/lib/files.js';
import { importFoodLog, importWorkbook, brandMapFromHistory, brandOf } from '../js/lib/importer.js';
import { foodFromPer100g, foodFromServing, nutrientsFor, gramsFor, makeEntry, foodIcon, nameKey, displayName, servingText } from '../js/lib/foodmodel.js';
import { parseTime, parseAnyDate, addDays, diffDays, weekStart, lastNDays, fmtRange, fmtDayRuns } from '../js/lib/dates.js';
import { kcalFromMacros, tidy, scale } from '../js/lib/nutrients.js';
import { parseServingSize } from '../js/lib/online.js';
import { validBarcode } from '../js/lib/barcode.js';

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} is not within ${eps} of ${b}`);

test('parseCsv handles quotes, embedded commas, escaped quotes, newlines, CRLF and a BOM', () => {
  const text = '﻿Date,Food Name,Note\r\n2026-01-02,"Rice, white","said ""hi"""\r\n2026-01-03,"Two\nlines",\r\n';
  const rows = parseCsv(text);
  assert.deepEqual(rows[0], ['Date', 'Food Name', 'Note']);
  assert.deepEqual(rows[1], ['2026-01-02', 'Rice, white', 'said "hi"']);
  assert.equal(rows[2][1], 'Two\nlines');
  const objs = toObjects(rows);
  assert.equal(objs.length, 2);
  assert.equal(objs[0]['Food Name'], 'Rice, white');
});

test('exportDayFromName reads the day an export was made from the timestamp in its name', () => {
  assert.equal(exportDayFromName('MacroFactor-20301231235959.csv'), '2030-12-31');
  assert.equal(exportDayFromName('1a2b3c4d-MacroFactor-20300105070000.xlsx'), '2030-01-05');
  assert.equal(exportDayFromName('MacroFactor-20301231235959 (1).csv'), '2030-12-31', 'a copy made by the downloads folder');
  assert.equal(exportDayFromName('food log.csv'), null);
  assert.equal(exportDayFromName('MacroFactor-20301331235959.csv'), null, 'month 13 is no date');
  assert.equal(exportDayFromName('MacroFactor-20300230120000.csv'), null, 'nor is February 30');
  assert.equal(exportDayFromName('export-2030123123595.csv'), null, 'too few digits for a timestamp');
  assert.equal(exportDayFromName('export-120301231235959.csv'), null, 'part of a longer number');
  assert.equal(exportDayFromName('MacroFactor-20301231235959.csv', '2030-12-30'), null, 'a date after today is not trusted');
  assert.equal(exportDayFromName('MacroFactor-20301231235959.csv', '2030-12-31'), '2030-12-31');
  assert.equal(exportDayFromName(null), null);
});

test('date and time parsing accepts the formats found in exports', () => {
  assert.equal(parseTime('10:11 PM'), '22:11');
  assert.equal(parseTime('12:05 AM'), '00:05');
  assert.equal(parseTime('12:30 PM'), '12:30');
  assert.equal(parseTime('7:04'), '07:04');
  assert.equal(parseTime(''), '12:00');
  assert.equal(parseAnyDate('2026-3-9'), '2026-03-09');
  assert.equal(parseAnyDate('3/9/2026'), '2026-03-09');
  assert.equal(parseAnyDate(46000), '2025-12-09'); // Excel serial
  assert.equal(parseAnyDate('not a date'), null);
});

test('date helpers', () => {
  assert.equal(addDays('2026-02-28', 1), '2026-03-01');
  assert.equal(addDays('2024-02-28', 1), '2024-02-29');
  assert.equal(diffDays('2026-11-01', '2026-11-08'), 7); // across a daylight-saving change
  assert.equal(weekStart('2026-12-05'), '2026-11-30'); // weeks start on Monday
  assert.deepEqual(lastNDays('2026-01-02', 3), ['2025-12-31', '2026-01-01', '2026-01-02']);
  assert.match(fmtRange('2026-11-30', '2026-12-05'), /Nov 30/);
});

test('dates: a list of days is written with consecutive days as ranges', () => {
  assert.equal(fmtDayRuns(['2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13']), 'Dec 9–13');
  assert.equal(fmtDayRuns(['2026-12-13', '2026-12-09', '2026-12-11', '2026-12-12', '2026-12-04']), 'Dec 4, Dec 9, Dec 11–13', 'any order in');
  assert.equal(fmtDayRuns(['2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02']), 'Nov 29 – Dec 2', 'across a month end');
  assert.equal(fmtDayRuns(['2026-12-31', '2027-01-01']), 'Dec 31 – Jan 1', 'across a year end');
  assert.equal(fmtDayRuns(['2026-12-09']), 'Dec 9');
  assert.equal(fmtDayRuns(['2026-12-09', '2026-12-09', '2026-12-10']), 'Dec 9–10', 'a day given twice counts once');
  assert.equal(fmtDayRuns([]), '');
});

const ROWS = toObjects(parseCsv([
  'Date,Time,Food Name,Serving Size,Serving Qty,Serving Weight (g),Calories (kcal),Protein (g),Fat (g),Carbs (g),Fiber (g)',
  '2026-01-01,8:00 AM,Test Oats,cup,1,80,300,10,5,54,8',
  '2026-01-01,8:00 AM,Almond Milk,ml,250,1,40,1,3,2,',
  '2026-01-02,7:30 PM,Test Oats,cup,0.5,80,150,5,2.5,27,4',
  '2026-01-03,9:15 AM,Test Oats,g,40,1,150,5,2.5,27,4',
  '2026-01-03,1:00 PM,Protein Bar,bar,2,60,420,40,14,44,6',
  ',,,,,,,,,,',
].join('\n')));

test('importFoodLog builds log entries with totals as exported', () => {
  const { entries } = importFoodLog(ROWS);
  assert.equal(entries.length, 5);
  const e = entries[0];
  assert.deepEqual({ date: e.date, time: e.time, name: e.name, unit: e.unit, qty: e.qty, grams: e.grams, src: e.src },
    { date: '2026-01-01', time: '08:00', name: 'Test Oats', unit: 'cup', qty: 1, grams: 80, src: 'import' });
  assert.deepEqual({ kcal: e.n.kcal, protein: e.n.protein, fat: e.n.fat, carbs: e.n.carbs, fiber: e.n.fiber }, { kcal: 300, protein: 10, fat: 5, carbs: 54, fiber: 8 });
  assert.equal(entries[1].n.fiber, undefined, 'blank cells are "unknown", not zero');
  assert.equal(new Set(entries.map((x) => x.id)).size, 5, 'ids are unique');
  assert.ok(entries[0].ord > entries[1].ord, 'same-minute items keep a stable, reversed order');
  assert.equal(entries[2].grams, 40);
});

test('importFoodLog derives a food library with per-unit nutrition and alternative servings', () => {
  const { foods } = importFoodLog(ROWS);
  assert.deepEqual(foods.map((f) => f.name).sort(), ['Almond Milk', 'Protein Bar', 'Test Oats']);
  const oats = foods.find((f) => f.name === 'Test Oats');
  assert.equal(oats.count, 3);
  assert.equal(oats.source, 'history');
  // most recently used unit ("g") becomes the base serving
  assert.equal(oats.servings[0].label, 'g');
  near(oats.n.kcal, 150 / 40);
  const cup = oats.servings.find((s) => s.label === 'cup');
  near(cup.mult * oats.n.kcal, 300, 1e-6);
  assert.equal(cup.grams, 80);
  near(nutrientsFor(oats, oats.servings.indexOf(cup), 0.5).protein, 5, 1e-6);
  const bar = foods.find((f) => f.name === 'Protein Bar');
  near(bar.n.kcal, 210); near(bar.n.protein, 20);
  assert.equal(bar.defQty, 2, 'remembers the amount last logged');
  assert.ok(bar.servings.some((s) => s.label === 'g') && bar.servings.some((s) => s.label === 'oz'), 'offers weight units when the serving weight is known');
  const milk = foods.find((f) => f.name === 'Almond Milk');
  assert.ok(!milk.servings.some((s) => s.label === 'oz'), 'volume units do not get weight conversions');
});

test('brand names from the history sheet are attached only when unambiguous', () => {
  const map = brandMapFromHistory(['Greek Yogurt By Acme', 'Granola By Acme', 'Granola By Other', 'Plain food']);
  assert.equal(map.get('greek yogurt'), 'Greek Yogurt By Acme');
  assert.equal(map.has('granola'), false);
  assert.equal(brandOf('Greek Yogurt By Acme'), 'Acme');
  assert.equal(brandOf('Standby rice'), '');
  const rows = toObjects(parseCsv('Date,Time,Food Name,Serving Size,Serving Qty,Calories (kcal)\n2026-01-01,8:00 AM,greek yogurt,cup,1,120'));
  const { entries, foods } = importFoodLog(rows, map);
  assert.equal(entries[0].name, 'Greek Yogurt By Acme');
  assert.equal(foods[0].brand, 'Acme');
});

test('importWorkbook reads weights, trend, expenditure and partial-logging flags', () => {
  const wb = importWorkbook({
    'Scale Weight': [['Date', 'Weight (lb)', 'Fat Percent'], ['2026-01-01', 180.2, ''], ['2026-01-02', '179.6', 21.5], ['', '', '']],
    'Weight Trend': [['Date', 'Trend Weight (lb)'], ['2026-01-01', 180.2], ['2026-01-02', 180.14]],
    Expenditure: [['Date', 'Expenditure'], ['2026-01-01', 2500], ['2026-01-02', 2504]],
    'Partial Logging': [['Date', 'Partial Logging'], ['2026-01-02', 'Yes'], ['2026-01-03', 'No']],
  });
  assert.deepEqual(wb.weights, [{ date: '2026-01-01', lb: 180.2 }, { date: '2026-01-02', lb: 179.6, fatPct: 21.5 }]);
  assert.equal(wb.trend['2026-01-02'], 180.14);
  assert.equal(wb.expenditure['2026-01-02'], 2504);
  assert.deepEqual(wb.partial, { '2026-01-02': true });
});

test('importWorkbook converts kilogram exports to pounds', () => {
  const wb = importWorkbook({ 'Scale Weight': [['Date', 'Weight (kg)'], ['2026-01-01', 80]], 'Weight Trend': [['Date', 'Trend Weight (kg)'], ['2026-01-01', 80]] });
  near(wb.weights[0].lb, 176.37, 0.01);
  near(wb.trend['2026-01-01'], 176.37, 0.01);
});

test('foods built from per-100 g data scale by serving', () => {
  const f = foodFromPer100g({ id: 'x:1', source: 'usda', name: 'Bananas, raw', per100g: { kcal: 89, protein: 1.09, carbs: 22.84, fat: 0.33 }, servings: [{ label: '1 medium', grams: 118 }, { label: 'bad', grams: 0 }] });
  assert.deepEqual(f.servings.map((s) => s.label), ['1 medium', 'g', 'oz']);
  assert.equal(f.defQty, 1);
  near(nutrientsFor(f, 0, 1).kcal, 105.02, 0.01);
  near(nutrientsFor(f, 1, 100).kcal, 89, 1e-9);
  near(gramsFor(f, 2, 2), 56.699, 0.001);
  const bare = foodFromPer100g({ id: 'x:2', source: 'usda', name: 'Flour', per100g: { kcal: 364 } });
  assert.equal(bare.defQty, 100, 'foods without household measures default to 100 g');
});

test('foods built from a nutrition label keep the label serving and add weight units', () => {
  const f = foodFromServing({ id: 'c:1', source: 'custom', name: 'Bar', brand: 'Acme', barcode: '036000291452', perServing: { kcal: 210, protein: 20 }, label: 'bar', grams: 60 });
  near(nutrientsFor(f, 0, 2).kcal, 420);
  near(nutrientsFor(f, f.servings.findIndex((s) => s.label === 'g'), 30).protein, 10);
  assert.equal(displayName(f), 'Bar By Acme');
  const e = makeEntry(f, 0, 1.5, '2026-01-05', '09:30');
  assert.deepEqual({ date: e.date, time: e.time, unit: e.unit, qty: e.qty, grams: e.grams, kcal: e.n.kcal, src: e.src }, { date: '2026-01-05', time: '09:30', unit: 'bar', qty: 1.5, grams: 90, kcal: 315, src: 'app' });
});

test('nutrient helpers', () => {
  assert.equal(kcalFromMacros({ protein: 20, fat: 10, carbs: 30 }), 290);
  assert.deepEqual(tidy(scale({ kcal: 100, protein: 3.333333 }, 2)).kcal, 200);
  assert.equal(nameKey('  Greek   YOGURT '), 'greek yogurt');
});

test('amounts fold in the count that a household measure already carries', () => {
  assert.equal(servingText(1, '1 cup'), '1 cup');
  assert.equal(servingText(2, '1 cup, mashed'), '2 cup, mashed');
  assert.equal(servingText(2, '3 oz'), '6 oz');
  assert.equal(servingText(3, '1/2 pizza'), '1.5 pizza');
  assert.equal(servingText(0.9, 'serving'), '0.9 serving');
  assert.equal(servingText(150, 'g'), '150 g');
  assert.equal(servingText(1, '12 fl oz can'), '12 fl oz can');
});

test('food icons follow the main ingredient', () => {
  assert.equal(foodIcon('Butter chicken'), '🍗');
  assert.equal(foodIcon('Peanut butter'), '🥜');
  assert.equal(foodIcon('Butter, salted'), '🧈');
  assert.equal(typeof foodIcon('Something unheard of'), 'string');
});

test('serving-size text from product labels', () => {
  assert.deepEqual(parseServingSize('1 bag (32 g)'), { count: 1, label: 'bag' });
  assert.deepEqual(parseServingSize('2 cookies (30g)'), { count: 2, label: 'cookies' });
  assert.deepEqual(parseServingSize('30 g'), { count: 30, label: 'g' });
  assert.deepEqual(parseServingSize('1/2 cup'), { count: 0.5, label: 'cup' });
  assert.equal(parseServingSize(''), null);
});

test('barcode check digits', () => {
  assert.equal(validBarcode('3017620422003'), true); // EAN-13
  assert.equal(validBarcode('036000291452'), true); // UPC-A
  assert.equal(validBarcode('3017620422004'), false);
  assert.equal(validBarcode('96385074'), true); // EAN-8
  assert.equal(validBarcode('12345'), false);
});
