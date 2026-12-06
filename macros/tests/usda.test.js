// Tests for the bundled USDA SR28 database and its search module.
// Run: node --test macros/tests/usda.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { loadUsda, setUsdaData, searchUsda, usdaFoodById } from '../js/lib/usda.js';

const data = JSON.parse(readFileSync(new URL('../data/usda.json', import.meta.url), 'utf8'));
setUsdaData(data);

const NUTRIENT_IDS = [
  'kcal', 'protein', 'fat', 'carbs', 'fiber', 'sugars', 'satFat', 'monoFat', 'polyFat',
  'cholesterol', 'sodium', 'potassium', 'calcium', 'iron', 'magnesium', 'phosphorus', 'zinc',
  'copper', 'manganese', 'selenium', 'vitA', 'vitC', 'vitD', 'vitE', 'vitK', 'b1', 'b2', 'b3',
  'b5', 'b6', 'b12', 'folate', 'choline', 'water',
];

const names = (query, limit = 5) => searchUsda(query, limit).map((f) => f.name);
const isBranded = (name) => /[A-Z]{3,}/.test(name.replace(/USDA|NFS/g, ''));

// ---------------------------------------------------------------- data file

test('data file has the documented shape', () => {
  assert.match(data.source, /Standard Reference, Release 28/);
  assert.deepEqual(data.nutrients, NUTRIENT_IDS);
  assert.ok(data.foods.length > 8000 && data.foods.length < 8789, `count ${data.foods.length}`);
  assert.ok(Number.isInteger(data.common) && data.common > 0 && data.common < data.foods.length);
  assert.equal(data.groups['0100'], 'Dairy and Egg Products');
  assert.equal(data.groups['0300'], undefined, 'baby foods are excluded');
  assert.equal(data.groups['3500'], undefined, 'American Indian/Alaska Native foods are excluded');

  const seen = new Set();
  for (const food of data.foods) {
    assert.equal(food.length, 5);
    const [ndbNo, name, group, values, portions] = food;
    assert.match(ndbNo, /^\d{5}$/);
    assert.ok(!seen.has(ndbNo), `duplicate ${ndbNo}`);
    seen.add(ndbNo);
    assert.ok(typeof name === 'string' && name.length > 0 && name === name.trim());
    assert.ok(data.groups[group], `unknown group ${group} for ${ndbNo}`);
    assert.ok(values.length >= 4 && values.length <= NUTRIENT_IDS.length);
    for (let k = 0; k < values.length; k++) {
      const v = values[k];
      assert.ok(v === null || (typeof v === 'number' && Number.isFinite(v) && v >= 0), `${ndbNo} ${NUTRIENT_IDS[k]}=${v}`);
    }
    for (let k = 0; k < 4; k++) assert.notEqual(values[k], null, `${ndbNo} is missing ${NUTRIENT_IDS[k]}`);
    assert.ok(portions.length <= 2);
    for (const [label, grams] of portions) {
      assert.ok(typeof label === 'string' && label.length > 0 && label !== 'g' && label !== 'oz');
      assert.ok(typeof grams === 'number' && grams > 0, `${ndbNo} portion ${label}=${grams}`);
    }
  }
});

test('loadUsda resolves to the installed database', async () => {
  assert.equal(await loadUsda(), data);
});

// ---------------------------------------------------------------- food objects

test('usdaFoodById returns the app food shape', () => {
  const butter = usdaFoodById('01001');
  assert.deepEqual(
    { ...butter, per100g: undefined },
    {
      id: 'usda:01001',
      source: 'usda',
      name: 'Butter, salted',
      brand: '',
      group: 'Dairy and Egg Products',
      servings: [
        { label: '1 pat (1" sq, 1/3" high)', grams: 5 },
        { label: '1 tbsp', grams: 14.2 },
        { label: 'g', grams: 1 },
        { label: 'oz', grams: 28.3495 },
      ],
      defaultServing: 0,
      per100g: undefined,
    },
  );
  assert.equal(butter.per100g.kcal, 717);
  assert.equal(butter.per100g.protein, 0.85);
  assert.equal(butter.per100g.fat, 81.11);
  assert.equal(butter.per100g.carbs, 0.06);
  assert.equal(butter.per100g.sodium, 643);
  assert.equal(butter.per100g.vitA, 684);
  for (const key of Object.keys(butter.per100g)) assert.ok(NUTRIENT_IDS.includes(key), key);

  assert.deepEqual(usdaFoodById('usda:01001'), butter);
  assert.equal(usdaFoodById('99999'), null);
  assert.equal(usdaFoodById(undefined), null);
});

test('missing nutrients are omitted and foods without measures get g and oz only', () => {
  // Distilled vodka: SR28 has no vitamin A/D/E/K or choline values for it.
  const vodka = usdaFoodById('14051');
  for (const key of ['vitA', 'vitD', 'vitE', 'vitK', 'choline']) assert.ok(!(key in vodka.per100g), key);
  assert.equal(vodka.per100g.kcal, 231);
  assert.equal(vodka.per100g.vitC, 0);

  const bare = data.foods.find((f) => f[4].length === 0);
  const food = usdaFoodById(bare[0]);
  assert.deepEqual(food.servings, [{ label: 'g', grams: 1 }, { label: 'oz', grams: 28.3495 }]);
  assert.equal(food.defaultServing, 0);
});

test('calories roughly equal 4p + 4c + 9f', () => {
  const ids = ['01001', '01123', '09040', '05062', '20045', '04053', '12061', '11090', '01077', '23572'];
  for (const id of ids) {
    const { name, per100g: n } = usdaFoodById(id);
    const estimate = 4 * n.protein + 4 * n.carbs + 9 * n.fat;
    assert.ok(Math.abs(estimate - n.kcal) <= 10 + 0.12 * n.kcal, `${name}: ${n.kcal} kcal vs ${estimate.toFixed(0)} from macros`);
  }
});

// ---------------------------------------------------------------- search ranking

// [query, pattern the top hit must match, pattern at least 3 of the top 5 must match]
const EXPECTED = [
  ['egg', /^Egg, whole, raw, fresh$/, /^Egg, /],
  ['chicken breast', /^Chicken, broilers? or fryers, breast, .*raw$/, /^Chicken, .*breast/],
  ['banana', /^Bananas, raw$/, /banana/i],
  ['white rice cooked', /^Rice, white, long-grain, regular, enriched, cooked$/, /^Rice, white, .*cooked/],
  ['cheddar', /^Cheese, cheddar$/, /^Cheese, cheddar/],
  ['olive oil', /^Oil, olive, salad or cooking$/, /olive/i],
  ['oats', /^Cereals, oats, regular and quick, not fortified, dry$/, /\boats?\b/i],
  ['greek yogurt', /^Yogurt, Greek, plain, /, /^Yogurt, Greek/],
  ['salmon', /^Fish, salmon, Atlantic, farmed, raw$/, /^Fish, salmon/],
  ['avocado', /^Avocados, raw, all commercial varieties$/, /^Avocados, raw/],
  ['almonds', /^Nuts, almonds$/, /^Nuts, almonds/],
  ['broccoli', /^Broccoli, raw$/, /^Broccoli/],
  ['ground beef', /^Beef, ground, \d+% lean meat \/ \d+% fat, raw$/, /^Beef, ground, /],
  ['whole milk', /^Milk, whole, 3\.25% milkfat, with added vitamin D$/, /^Milk, .*whole/],
  ['potato baked', /^Potatoes, baked, flesh and skin, without salt$/, /^Potatoes, .*baked/],
];

for (const [query, top, most] of EXPECTED) {
  test(`search "${query}" ranks sensible generic foods first`, (t) => {
    const hits = names(query, 5);
    t.diagnostic(`${query}: ${hits.map((n, i) => `${i + 1}. ${n}`).join(' | ')}`);
    assert.ok(hits.length >= 3, `only ${hits.length} hits`);
    assert.match(hits[0], top);
    const good = hits.filter((n) => most.test(n)).length;
    assert.ok(good >= Math.min(3, hits.length), `only ${good} of the top ${hits.length} match ${most}: ${hits.join(' | ')}`);
    assert.ok(!hits.slice(0, 3).some(isBranded), `brand in the top 3: ${hits.join(' | ')}`);
  });
}

test('every query token must match a word prefix, case-insensitively', () => {
  for (const query of ['chicken breast raw', 'CHICKEN BREAST RAW', '  Chick   brea  ra ']) {
    const hits = names(query, 20);
    assert.ok(hits.length > 0, query);
    for (const name of hits) {
      assert.match(name, /\bchick/i);
      assert.match(name, /\bbrea/i);
      assert.match(name, /\bra/i);
    }
  }
  assert.deepEqual(names('zzzznotafood'), []);
  assert.deepEqual(names('chicken zzzznotafood'), []);
  assert.deepEqual(names(''), []);
  assert.deepEqual(names('  ,, '), []);
  assert.deepEqual(searchUsda(null), []);
});

test('plural and singular forms find the same foods', () => {
  assert.equal(names('eggs', 1)[0], 'Egg, whole, raw, fresh');
  assert.equal(names('tomatoes', 1)[0], names('tomato', 1)[0]);
  assert.match(names('tomato', 1)[0], /^Tomatoes, red, ripe, raw/);
  assert.equal(names('blueberry', 1)[0], 'Blueberries, raw');
  assert.equal(names('strawberries', 1)[0], 'Strawberries, raw');
  assert.equal(names('peach', 1)[0], 'Peaches, yellow, raw');
  assert.equal(names('avocados', 1)[0], names('avocado', 1)[0]);
  // A complete word is not treated as a prefix of a different word's stem.
  assert.ok(!names('peas', 10).some((n) => /^Pears|^Peanut|^Peach/.test(n)));
  assert.ok(!names('eggs', 10).some((n) => /Eggplant|Eggnog/.test(n)));
});

test('whole words beat prefixes, and typing narrows down as expected', () => {
  assert.ok(!names('egg', 5).some((n) => /Eggplant|Eggnog/.test(n)));
  assert.match(names('chick', 1)[0], /^Chicken, /);
  assert.match(names('brocc', 1)[0], /^Broccoli, raw$/);
  assert.match(names('greek y', 1)[0], /^Yogurt, Greek/);
  assert.match(names('2% milk', 1)[0], /^Milk, reduced fat, fluid, 2% milkfat/);
});

test('everyday words USDA does not use still find the staple', () => {
  assert.match(names('oatmeal', 1)[0], /^Cereals, oats, regular and quick, .*cooked with water/);
  assert.match(names('bell pepper', 1)[0], /^Peppers, sweet, (red|green), raw$/);
  assert.match(names('bacon', 1)[0], /^Pork, cured, bacon, /);
  assert.match(names('steak', 1)[0], /^Beef, top sirloin, steak/);
  assert.match(names('spaghetti', 1)[0], /^Pasta, cooked, enriched/);
  assert.match(names('scallions', 1)[0], /^Onions, spring or scallions/);
  assert.equal(names('ketchup', 1)[0], 'Catsup');
  assert.match(names('french fries', 1)[0], /french fried/);
});

test('brand-name products rank below generic foods unless the brand is named', () => {
  for (const query of ['corn', 'cheese', 'chocolate', 'chicken', 'cereal', 'soup', 'cookies', 'crackers']) {
    const hits = names(query, 10);
    assert.ok(hits.length === 10, query);
    assert.ok(!hits.some(isBranded), `"${query}": ${hits.filter(isBranded).join(' | ')}`);
  }
  for (const [query, brand] of [["kellogg's", /KELLOGG/], ['kelloggs', /KELLOGG/], ['mcdonalds', /McDONALD'S/], ['cheerios', /CHEERIOS/]]) {
    const hits = names(query, 5);
    assert.equal(hits.length, 5, query);
    for (const name of hits) assert.match(name, brand);
  }
  assert.equal(names('big mac', 1)[0], "McDONALD'S, BIG MAC");
});

test('limit is respected and results are fresh objects', () => {
  assert.equal(searchUsda('chicken').length, 30);
  assert.equal(searchUsda('chicken', 7).length, 7);
  assert.deepEqual(searchUsda('chicken', 0), []);
  const [a] = searchUsda('banana', 1);
  a.per100g.kcal = -1;
  a.servings.length = 0;
  const [b] = searchUsda('banana', 1);
  assert.equal(b.per100g.kcal, 89);
  assert.equal(b.servings.length, 4);
});

test('search is fast enough to run on every keystroke', () => {
  const queries = ['c', 'ch', 'chi', 'chic', 'chick', 'chicke', 'chicken', 'chicken b', 'chicken breast', 's', 'b', 'white rice cooked'];
  const start = performance.now();
  for (let rep = 0; rep < 5; rep++) for (const q of queries) searchUsda(q);
  const perQuery = (performance.now() - start) / (5 * queries.length);
  assert.ok(perQuery < 50, `${perQuery.toFixed(1)} ms per query`);
});

test('the staples table in usda.js matches the database', () => {
  // Each staple line reads:  '01123': 'aliases', // Exact USDA name
  const source = readFileSync(new URL('../js/lib/usda.js', import.meta.url), 'utf8');
  const byId = new Map(data.foods.map((f) => [f[0], f[1]]));
  const lines = [...source.matchAll(/^ {2}'(\d{5})': '[^']*', \/\/ (.*)$/gm)];
  assert.ok(lines.length > 100, `found ${lines.length} staples`);
  const seen = new Set();
  for (const [, ndbNo, name] of lines) {
    assert.ok(!seen.has(ndbNo), `staple ${ndbNo} listed twice`);
    seen.add(ndbNo);
    assert.equal(byId.get(ndbNo), name, `staple ${ndbNo}`);
  }
});
