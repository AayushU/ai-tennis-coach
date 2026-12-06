// Tests for the bundled FNDDS survey-foods database (prepared foods and mixed
// dishes) and for searching it together with SR28.
// Run: node --test macros/tests/fndds.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { loadUsda, setUsdaData, setFnddsData, searchUsda, usdaFoodById } from '../js/lib/usda.js';
import { foodFromPer100g } from '../js/lib/foodmodel.js';

const text = readFileSync(new URL('../data/fndds.json', import.meta.url), 'utf8');
const fndds = JSON.parse(text);
const sr28 = JSON.parse(readFileSync(new URL('../data/usda.json', import.meta.url), 'utf8'));
setUsdaData(sr28);
setFnddsData(fndds);

const isFndds = (food) => /^usda:f\d{8}$/.test(food.id);
const isSr28 = (food) => /^usda:\d{5}$/.test(food.id);
const names = (query, limit = 5) => searchUsda(query, limit).map((f) => f.name);
const show = (hits) => hits.map((f, i) => `${i + 1}. ${isFndds(f) ? '[FNDDS]' : '[SR28]'} ${f.name}`).join(' | ');

/** Run `fn` with SR28 alone, then put FNDDS back. */
function withoutFndds(fn) {
  setFnddsData(null);
  try {
    return fn();
  } finally {
    setFnddsData(fndds);
  }
}

// ---------------------------------------------------------------- data file

test('fndds.json has the same layout as usda.json', () => {
  assert.match(fndds.source, /FNDDS/);
  assert.match(fndds.source, /public domain/);
  assert.deepEqual(fndds.nutrients, sr28.nutrients);
  assert.ok(fndds.foods.length > 5000 && fndds.foods.length <= 5432, `count ${fndds.foods.length}`);
  assert.equal(fndds.common, fndds.foods.length);
  assert.ok(text.length < 1.6e6, `${text.length} bytes`);
  assert.equal(fndds.groups['3602'], 'Pizza');
  assert.equal(fndds.groups['3702'], 'Burgers');

  const keys = fndds.nutrients;
  const manganese = keys.indexOf('manganese');
  const b5 = keys.indexOf('b5');
  const srIds = new Set(sr28.foods.map((f) => f[0]));
  let previous = '';
  for (const food of fndds.foods) {
    assert.equal(food.length, 5);
    const [id, name, group, values, portions] = food;
    assert.match(id, /^f\d{8}$/);
    assert.ok(id > previous, `${id} is out of order or repeated`);
    previous = id;
    assert.ok(!srIds.has(id));
    assert.ok(typeof name === 'string' && name.length > 0 && name === name.trim() && !/\s\s|\s,/.test(name), name);
    assert.ok(fndds.groups[group], `unknown category ${group} for ${id}`);
    assert.ok(values.length >= 4 && values.length <= keys.length);
    for (let k = 0; k < values.length; k++) {
      const v = values[k];
      assert.ok(v === null || (typeof v === 'number' && Number.isFinite(v) && v >= 0), `${id} ${keys[k]}=${v}`);
    }
    for (let k = 0; k < 4; k++) assert.notEqual(values[k], null, `${id} is missing ${keys[k]}`);
    // FNDDS does not publish these two.
    assert.equal(values[manganese] ?? null, null);
    assert.equal(values[b5] ?? null, null);
    assert.ok(portions.length <= 6, `${id} has ${portions.length} portions`);
    const labels = new Set();
    for (const [label, grams] of portions) {
      assert.ok(typeof label === 'string' && label.length > 0 && label !== 'g' && label !== 'oz');
      assert.doesNotMatch(label, /quantity not specified|guideline amount/i);
      assert.ok(!labels.has(label.toLowerCase()), `${id} repeats portion ${label}`);
      labels.add(label.toLowerCase());
      assert.ok(typeof grams === 'number' && grams > 0, `${id} portion ${label}=${grams}`);
    }
  }
});

test('baby foods, formula and recipe-ingredient codes are left out', () => {
  for (const code of Object.keys(fndds.groups)) {
    assert.ok(!/^(90|92|94|96)/.test(code), `category ${code} ${fndds.groups[code]}`);
    assert.doesNotMatch(fndds.groups[code], /baby|formula|human milk/i);
  }
  for (const [, name] of fndds.foods) assert.doesNotMatch(name, /\bas ingredient\b|\bfor use (with|on)\b/i);
});

// Per 100 g, as published in food_nutrient.csv of the October 2024 FoodData
// Central "Survey (FNDDS)" download (after the rounding done by build-fndds.py).
const PUBLISHED = {
  f27510155: {
    name: 'Cheeseburger, NFS',
    n: {
      kcal: 296, protein: 17.87, fat: 16.15, carbs: 18.71, fiber: 0.6, sugars: 2.98, satFat: 6.86, monoFat: 5.86,
      polyFat: 1.11, cholesterol: 54, sodium: 438, potassium: 219, calcium: 171, iron: 2.53, magnesium: 22,
      phosphorus: 198, zinc: 3.12, copper: 0.083, selenium: 23.6, vitA: 34, vitC: 0.5, vitD: 0.6, vitE: 0.19,
      vitK: 3.2, b1: 0.215, b2: 0.243, b3: 4.231, b6: 0.255, b12: 1.62, folate: 60, choline: 46.2, water: 45.1,
    },
  },
  f58137210: {
    name: 'Pad Thai, NFS',
    n: { kcal: 154, protein: 8.13, fat: 7.5, carbs: 14.36, fiber: 1.2, sugars: 4.06, sodium: 384, vitK: 19.9, folate: 24, water: 68.6 },
  },
  f92101900: {
    name: 'Coffee, Latte',
    n: { kcal: 43, protein: 2.81, fat: 1.61, carbs: 4.35, sugars: 4.06, calcium: 105, vitA: 69, vitD: 0.9, b12: 0.37, water: 90.6 },
  },
  f11111000: {
    name: 'Milk, whole',
    n: { kcal: 61, protein: 3.27, fat: 3.2, carbs: 4.63, satFat: 1.86, cholesterol: 12, calcium: 123, vitA: 32, vitD: 1.1, b12: 0.54, choline: 17.8 },
  },
  f58106220: {
    name: 'Pizza, cheese, from restaurant or fast food, thin crust',
    // Folate is DFE (129), not total folate (93).
    n: { kcal: 266, protein: 11.39, fat: 9.69, carbs: 33.33, fiber: 2.3, sodium: 540, iron: 2.48, selenium: 19.9, folate: 129 },
  },
};

test('nutrient columns match the published values for a few foods', () => {
  for (const [id, { name, n }] of Object.entries(PUBLISHED)) {
    const food = usdaFoodById(id);
    assert.equal(food.name, name);
    for (const [key, value] of Object.entries(n)) assert.equal(food.per100g[key], value, `${name}: ${key}`);
    for (const key of Object.keys(food.per100g)) assert.ok(fndds.nutrients.includes(key), key);
    assert.ok(!('manganese' in food.per100g) && !('b5' in food.per100g));
  }
  // The full row of one food, column by column.
  assert.deepEqual(usdaFoodById('f27510155').per100g, PUBLISHED.f27510155.n);
});

test('calories roughly equal 4p + 4c + 9f for mixed dishes', () => {
  for (const id of ['f27510155', 'f58137210', 'f58106220', 'f58102300', 'f27146150', 'f58151100', 'f55300010', 'f34001310']) {
    const { name, per100g: n } = usdaFoodById(id);
    const estimate = 4 * n.protein + 4 * n.carbs + 9 * n.fat;
    assert.ok(Math.abs(estimate - n.kcal) <= 10 + 0.12 * n.kcal, `${name}: ${n.kcal} kcal vs ${estimate.toFixed(0)} from macros`);
  }
});

// ---------------------------------------------------------------- loading

test('loadUsda loads both files, and SR28 search survives a missing fndds.json', async () => {
  setFnddsData(null);
  assert.equal(usdaFoodById('f27510155'), null);
  assert.deepEqual(names('pad thai'), []);

  // fndds.json cannot be read: loadUsda still resolves and SR28 still answers.
  assert.equal(await loadUsda(undefined, new URL('../data/no-such-file.json', import.meta.url)), sr28);
  assert.equal(names('banana', 1)[0], 'Bananas, raw');
  assert.ok(searchUsda('chicken', 30).every(isSr28));
  assert.deepEqual(names('pad thai'), []);

  // SR28 only, on request.
  assert.equal(await loadUsda(undefined, null), sr28);
  assert.deepEqual(names('pad thai'), []);

  // The next ordinary call fetches what is still missing.
  assert.equal(await loadUsda(), sr28);
  assert.equal(names('pad thai', 1)[0], 'Pad Thai, NFS');
  assert.equal(usdaFoodById('f27510155').name, 'Cheeseburger, NFS');

  setFnddsData(fndds);
  assert.throws(() => setFnddsData({ foods: 'nope' }), TypeError);
  assert.equal(names('pad thai', 1)[0], 'Pad Thai, NFS');
});

// ---------------------------------------------------------------- food objects

test('usdaFoodById resolves FNDDS ids to the app food shape', () => {
  const burger = usdaFoodById('f27510155');
  assert.deepEqual(
    { ...burger, per100g: undefined },
    {
      id: 'usda:f27510155',
      source: 'usda',
      name: 'Cheeseburger, NFS',
      brand: '',
      group: 'Burgers',
      servings: [
        { label: '1 cheeseburger', grams: 165 },
        { label: 'g', grams: 1 },
        { label: 'oz', grams: 28.3495 },
      ],
      defaultServing: 0,
      per100g: undefined,
    },
  );
  assert.deepEqual(usdaFoodById('usda:f27510155'), burger);
  assert.equal(usdaFoodById('f00000000'), null);
  assert.equal(usdaFoodById('usda:f00000000'), null);

  // SR28 ids are untouched by the second file.
  const butter = usdaFoodById('01001');
  assert.equal(butter.id, 'usda:01001');
  assert.equal(butter.name, 'Butter, salted');
  assert.equal(butter.group, 'Dairy and Egg Products');
  assert.deepEqual(butter, withoutFndds(() => usdaFoodById('usda:01001')));
});

test('the first portion is the amount USDA assumes when none is given', () => {
  const labels = (id) => usdaFoodById(id).servings.map((s) => `${s.label}=${s.grams}`);
  assert.deepEqual(labels('f92101900'), ['1 small=360', '1 fl oz=30', '1 cup (8 fl oz)=240', '1 medium=480', '1 large=600', 'g=1', 'oz=28.3495']);
  assert.equal(labels('f58102300')[0], '1 small/regular=220'); // Burrito, NFS
  assert.equal(labels('f63107010')[0], '1 banana=126');
  // More than six measures in the source: the cup stays, the whole pizzas go.
  assert.ok(labels('f71401000').includes('1 cup=60')); // french fries
  assert.deepEqual(labels('f58106220').slice(0, 2), ['1 piece, NFS=86', '1 piece, small pizza=59']);
  assert.equal(labels('f58106220').length, 8);
});

test('hits convert to app foods the way search.js does it', () => {
  const [hit] = searchUsda('pad thai', 1);
  assert.ok(isFndds(hit));
  for (const key of ['id', 'name', 'per100g', 'servings']) assert.ok(hit[key], key);
  const food = foodFromPer100g({
    id: hit.id, source: 'usda', name: hit.name, brand: '', per100g: hit.per100g,
    servings: hit.servings.filter((s) => s.label !== 'g' && s.label !== 'oz'), def: 0,
  });
  assert.equal(food.id, 'usda:f58137210');
  assert.equal(food.name, 'Pad Thai, NFS');
  assert.deepEqual(food.servings.map((s) => s.label), ['1 cup', 'g', 'oz']);
  assert.equal(food.servings[0].mult, 2);
  assert.equal(food.def, 0);
  assert.equal(food.defQty, 1);
  assert.equal(food.n.kcal, 154);
});

// ---------------------------------------------------------------- search: prepared foods

// [query, the top hit, a pattern that an FNDDS food among the top 3 must match]
const PREPARED = [
  ['cheeseburger', null, /^Cheeseburger, NFS$/],
  ['pad thai', /^Pad Thai, NFS$/, /^Pad Thai/],
  ['chicken tikka masala', /^Chicken curry$/, /^Chicken curry/], // FNDDS has no tikka masala: an alias
  ['burrito', /^Burrito, NFS$/, /^Burrito, /],
  ['pepperoni pizza', /^Pizza with pepperoni, from restaurant or fast food/, /^Pizza with pepperoni/],
  ['caesar salad', /^Caesar salad, /, /^Caesar salad, /],
  ['french toast', /^French toast, NFS$/, /^French toast/],
  ['ramen', /^Ramen bowl, NFS$/, /^Ramen bowl/],
  ['sushi', /^Sushi, NFS$/, /^Sushi/],
  ['latte', /^Coffee, Latte$/, /^Coffee, Latte/],
  ['breakfast sandwich', /^Egg sandwich on /, /^Egg sandwich on (croissant|biscuit|bagel|English muffin)/], // an alias
  ['chicken sandwich', /^Chicken fillet sandwich, NFS$/, /^Chicken fillet sandwich/],
  ['chicken nuggets', /^Chicken nuggets, NFS$/, /^Chicken nuggets/],
  ['fried rice', /^Rice, fried, NFS$/, /^Rice, fried/],
  ['grilled cheese', /^Grilled cheese sandwich, NFS$/, /^Grilled cheese sandwich/],
  ['lo mein', /^Lo mein, NFS$/, /^Lo mein/],
  ['quesadilla', /^Quesadilla, NFS$/, /^Quesadilla/],
  ['smoothie', /^Fruit smoothie, NFS$/, /smoothie/],
];

for (const [query, top, good] of PREPARED) {
  test(`search "${query}" finds prepared foods from FNDDS`, (t) => {
    const hits = searchUsda(query, 5);
    t.diagnostic(`${query}: ${show(hits)}`);
    assert.ok(hits.length >= 2, `only ${hits.length} hits`);
    if (top) {
      assert.match(hits[0].name, top);
      assert.ok(isFndds(hits[0]), show(hits));
    }
    assert.ok(hits.slice(0, 3).some((f) => isFndds(f) && good.test(f.name)), show(hits));
    assert.ok(!hits.slice(0, 3).some((f) => /school|\((McDonalds|Burger King)\)/.test(f.name)), show(hits));
  });
}

test('everyday dish names that FNDDS does not use find the dish', () => {
  const ALIASED = [
    ['mac and cheese', /^Macaroni or noodles with cheese$/],
    ['macaroni and cheese', /^Macaroni or noodles with cheese$/],
    ['donut', /^Doughnut, NFS$/],
    ['donuts', /^Doughnut, NFS$/],
    ['milkshake', /^Milk shake/],
    ['blt', /^Bacon, lettuce, tomato sandwich/],
    ['pb&j', /^Peanut butter and jelly sandwich, NFS$/],
    ['tater tots', /^Potato tots, NFS$/],
    ['meatloaf', /^Meat ?loaf/],
    ['philly cheesesteak', /^Cheese steak sandwich/],
    ['kebab', /shish kabob/],
    ['butter chicken', /^Chicken curry/],
    ['diet coke', /^Soft drink, cola, diet$/],
    ['frappuccino', /^Frozen coffee drink$/],
    ['boba', /^Tea, bubble$/],
  ];
  for (const [query, top] of ALIASED) {
    const hits = searchUsda(query, 3);
    assert.ok(hits.length > 0, query);
    assert.match(hits[0].name, top, `${query}: ${show(hits)}`);
    assert.ok(isFndds(hits[0]));
  }
  // Where SR28 has a staple under the same everyday name, the staple stays first.
  for (const query of ['burger', 'fries', 'soda', 'hamburger', 'pizza', 'french fries']) {
    const hits = searchUsda(query, 5);
    assert.ok(isSr28(hits[0]), `${query}: ${show(hits)}`);
    assert.ok(hits.slice(1).some(isFndds), `${query}: ${show(hits)}`);
  }
});

test('the alias rules in usda.js still match FNDDS names', () => {
  // Each rule reads:  [/pattern on the FNDDS name/, 'aliases'],
  const source = readFileSync(new URL('../js/lib/usda.js', import.meta.url), 'utf8');
  const rules = [...source.matchAll(/^ {2}\[\/(.+)\/, '([^']+)'\],$/gm)];
  assert.ok(rules.length >= 15, `found ${rules.length} alias rules`);
  for (const [, pattern, aliases] of rules) {
    const re = new RegExp(pattern);
    assert.ok(fndds.foods.some((f) => re.test(f[1])), `no FNDDS food matches /${pattern}/`);
    for (const alias of aliases.split(',')) {
      const hits = searchUsda(alias, 10);
      assert.ok(hits.some((f) => isFndds(f) && re.test(f.name)), `"${alias.trim()}": ${show(hits)}`);
    }
  }
});

// ---------------------------------------------------------------- search: staples stay SR28

// The plain staple people nearly always mean is an SR28 food, with or without
// FNDDS: [query, the top hit, how many of the top 3 must be SR28 foods (default 2)].
// The last few are words that FNDDS uses and SR28 does not ("Oatmeal, NFS",
// "Coffee, NS as to type"), so its foods follow right behind the staple.
const STAPLE_QUERIES = [
  ['banana', /^Bananas, raw$/],
  ['egg', /^Egg, whole, raw, fresh$/],
  ['chicken breast', /^Chicken, broilers? or fryers, breast, .*raw$/],
  ['rice', /^Rice, (white|brown), long-grain, /],
  ['milk', /^Milk, whole, 3\.25% milkfat/],
  ['oats', /^Cereals, oats, regular and quick, not fortified, dry$/],
  ['white rice cooked', /^Rice, white, long-grain, regular, enriched, cooked$/],
  ['cheddar', /^Cheese, cheddar$/],
  ['olive oil', /^Oil, olive, salad or cooking$/],
  ['greek yogurt', /^Yogurt, Greek, plain, /],
  ['salmon', /^Fish, salmon, Atlantic, farmed, raw$/],
  ['avocado', /^Avocados, raw, all commercial varieties$/],
  ['almonds', /^Nuts, almonds$/],
  ['broccoli', /^Broccoli, raw$/],
  ['ground beef', /^Beef, ground, \d+% lean meat \/ \d+% fat, raw$/],
  ['whole milk', /^Milk, whole, 3\.25% milkfat, with added vitamin D$/],
  ['potato baked', /^Potatoes, baked, flesh and skin, without salt$/],
  ['apple', /^Apples, raw, with skin$/],
  ['butter', /^Butter, salted$/],
  ['bread', /^Bread, /],
  ['pasta', /^Pasta, cooked, enriched/],
  ['chicken', /^Chicken, broilers? or fryers, /],
  ['beef', /^Beef, ground, /],
  ['tuna', /^Fish, tuna, light, canned in water/],
  ['yogurt', /^Yogurt, plain, /],
  ['spinach', /^Spinach, raw$/],
  ['tomato', /^Tomatoes, red, ripe, raw/],
  ['peanut butter', /^Peanut butter, smooth style, with salt$/],
  ['orange juice', /^Orange juice, chilled/],
  ['honey', /^Honey$/],
  ['oatmeal', /^Cereals, oats, regular and quick, .*cooked with water/, 1],
  ['bacon', /^Pork, cured, bacon, /],
  ['steak', /^Beef, top sirloin, steak/],
  ['coffee', /^Beverages, coffee, brewed, prepared with tap water$/, 1],
];

for (const [query, top, minSr28 = 2] of STAPLE_QUERIES) {
  test(`search "${query}" still puts the plain SR28 staple first`, (t) => {
    const before = withoutFndds(() => searchUsda(query, 5));
    const hits = searchUsda(query, 5);
    t.diagnostic(`${query}: ${show(hits)}`);
    assert.match(hits[0].name, top);
    assert.ok(isSr28(hits[0]), show(hits));
    assert.equal(hits[0].id, before[0].id, `top hit changed from ${before[0].name}`);
    const fromSr28 = hits.slice(0, 3).filter(isSr28).length;
    assert.ok(fromSr28 >= minSr28, `only ${fromSr28} SR28 foods in the top 3: ${show(hits)}`);
  });
}

test('the SR28-only ranking expectations hold with FNDDS loaded too', () => {
  // The same checks as the EXPECTED table in usda.test.js.
  const isBranded = (name) => /[A-Z]{3,}/.test(name.replace(/USDA|NFS/g, ''));
  const EXPECTED = [
    ['egg', /^Egg, /], ['chicken breast', /^Chicken, .*breast/], ['banana', /banana/i],
    ['white rice cooked', /^Rice, white, .*cooked/], ['cheddar', /^Cheese, cheddar/], ['olive oil', /olive/i],
    ['oats', /\boats?\b/i], ['greek yogurt', /^Yogurt, Greek/], ['salmon', /^Fish, salmon/],
    ['avocado', /^Avocados, raw/], ['almonds', /^Nuts, almonds/], ['broccoli', /^Broccoli/],
    ['ground beef', /^Beef, ground, /], ['whole milk', /^Milk, .*whole/], ['potato baked', /^Potatoes, .*baked/],
  ];
  for (const [query, most] of EXPECTED) {
    const hits = names(query, 5);
    const good = hits.filter((n) => most.test(n)).length;
    assert.ok(good >= 3, `"${query}": only ${good} of the top 5 match ${most}: ${hits.join(' | ')}`);
    assert.ok(!hits.slice(0, 3).some(isBranded), `"${query}": brand in the top 3: ${hits.join(' | ')}`);
  }
  assert.equal(names('eggs', 1)[0], 'Egg, whole, raw, fresh');
  assert.match(names('2% milk', 1)[0], /^Milk, reduced fat, fluid, 2% milkfat/);
  assert.match(names('bell pepper', 1)[0], /^Peppers, sweet, (red|green), raw$/);
  assert.equal(names('ketchup', 1)[0], 'Catsup');
  assert.equal(names('big mac', 1)[0], "McDONALD'S, BIG MAC");
  for (const name of names('mcdonalds', 5)) assert.match(name, /McDONALD'S/);
});

// ---------------------------------------------------------------- search: duplicates, brands, variants

test('an FNDDS food that SR28 has under the same name is not listed twice', () => {
  // [FNDDS id, its name, the SR28 name that says the same]
  const TWINS = [
    ['f63107010', 'Banana, raw', 'Bananas, raw'],
    ['f72201100', 'Broccoli, raw', 'Broccoli, raw'],
    ['f91302010', 'Honey', 'Honey'],
    ['f27510389', 'Big Mac (McDonalds)', "McDONALD'S, BIG MAC"],
    ['f82101500', 'Coconut oil', 'Oil, coconut'],
  ];
  for (const [id, name, twin] of TWINS) {
    assert.equal(usdaFoodById(id).name, name); // still there for anything that stored the id
    const hits = searchUsda(name, 30);
    assert.ok(hits.some((f) => f.name === twin && isSr28(f)), `${name}: ${show(hits.slice(0, 5))}`);
    assert.ok(!hits.some((f) => f.id === 'usda:' + id), `${name} is listed next to ${twin}`);
  }
  // Names that differ in substance are both kept.
  assert.ok(names('eclair', 30).includes('Cream puff, eclair, custard or cream filled, not iced'));
  // In general: no two hits of a staple query are spelled the same.
  for (const query of ['banana', 'broccoli', 'carrots', 'strawberries', 'bread', 'honey', 'kale', 'onions']) {
    const seen = new Set();
    for (const name of names(query, 30)) {
      const key = name.toLowerCase().replace(/s\b/g, '');
      assert.ok(!seen.has(key), `"${query}" lists ${name} twice`);
      seen.add(key);
    }
  }
});

test('FNDDS products named in parentheses rank below generic foods unless named', () => {
  const BRAND = /\((Red Bull|Monster|Rockstar|Burger King|McDonalds|Slim Fast|Clif Bar|Gatorade G|Powerade)\b/;
  for (const query of ['energy drink', 'sports drink', 'nutrition bar']) {
    // Generic foods first, then the products; a generic food never follows a product.
    const hits = names(query, 60).filter((n) => n.toLowerCase().startsWith(query));
    const firstProduct = hits.findIndex((n) => BRAND.test(n));
    assert.ok(firstProduct > 0, `"${query}": ${hits.slice(0, 5).join(' | ')}`);
    assert.ok(hits.slice(firstProduct).every((n) => /\([A-Z]/.test(n)), `"${query}": ${hits.join(' | ')}`);
  }
  assert.ok(names('red bull', 3).includes('Energy drink (Red Bull)'));
  assert.ok(names('whopper', 5).includes('Whopper (Burger King)'));
  assert.ok(names('clif bar', 3).some((n) => /\(Clif Bar\)/.test(n)));
});

test('school-lunch versions and "no cheese" variants do not lead', () => {
  for (const query of ['pizza', 'cheeseburger', 'hamburger', 'chicken nuggets', 'french toast', 'hash browns']) {
    const hits = names(query, 5);
    assert.ok(!hits.some((n) => /school/i.test(n)), `"${query}": ${hits.join(' | ')}`);
  }
  assert.ok(!names('pizza', 5).some((n) => /no cheese/.test(n)));
  assert.ok(names('school pizza', 5).every((n) => /school/i.test(n)));
  assert.equal(names('coleslaw', 1)[0], 'Coleslaw');
});

test('limit and prefix rules are the same for both files', () => {
  assert.equal(searchUsda('sandwich').length, 30);
  assert.equal(searchUsda('sandwich', 7).length, 7);
  for (const query of ['pepperoni pizza thin', 'PEPPERONI PIZZA THIN', ' pepp  piz thi ']) {
    const hits = names(query, 20);
    assert.ok(hits.length > 0, query);
    for (const name of hits) {
      assert.match(name, /\bpepp/i);
      assert.match(name, /\bpiz/i);
      assert.match(name, /\bthi/i);
    }
  }
  assert.deepEqual(names('pad zzzznotafood'), []);
  const [a] = searchUsda('pad thai', 1);
  a.per100g.kcal = -1;
  a.servings.length = 0;
  const [b] = searchUsda('pad thai', 1);
  assert.equal(b.per100g.kcal, 154);
  assert.equal(b.servings.length, 3);
});

test('search over both files is fast enough to run on every keystroke', () => {
  const queries = ['c', 'ch', 'chi', 'chic', 'chick', 'chicke', 'chicken', 'chicken s', 'chicken sandwich', 's', 'p', 'pepperoni pizza'];
  const start = performance.now();
  for (let rep = 0; rep < 5; rep++) for (const q of queries) searchUsda(q);
  const perQuery = (performance.now() - start) / (5 * queries.length);
  assert.ok(perQuery < 50, `${perQuery.toFixed(1)} ms per query`);
});

// ---------------------------------------------------------------- offline cache

test('the service worker keeps fndds.json next to usda.json', () => {
  const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  const lists = sw.split('\n').filter((line) => line.includes("'data/usda.json'"));
  assert.equal(lists.length, 1);
  assert.ok(lists[0].includes("'data/fndds.json'"), lists[0]);
});
