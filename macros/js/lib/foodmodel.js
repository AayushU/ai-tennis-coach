// The app-wide food model.
//
// food = {
//   id, source: 'history'|'custom'|'recipe'|'usda'|'off'|'fdc', name, brand?, barcode?,
//   n: { kcal, protein, fat, carbs, ... }   // nutrients for ONE "base amount"
//   servings: [{ label, mult, grams? }]      // 1 of this serving = `mult` base amounts (grams optional)
//   def: index of default serving, defQty: default quantity,
//   count?, lastUsed?  // usage stats for ranking
// }
// entry (a logged item) = { id, date, time, foodId?, name, unit, qty, grams?, n: totals, src }

import { scale, tidy } from './nutrients.js';

export const OZ = 28.3495;

export function hashStr(s) {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}
export function uid(prefix = 'e') {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
export const nameKey = (name) => String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');

/** Nutrients for qty × servings[idx]. */
export function nutrientsFor(food, idx, qty) {
  const s = food.servings[idx] || food.servings[0];
  return tidy(scale(food.n, (s ? s.mult : 1) * qty));
}
export function gramsFor(food, idx, qty) {
  const s = food.servings[idx];
  return s && s.grams ? s.grams * qty : null;
}

/** Build a food from per-100 g data + household measures [{label, grams}]. */
export function foodFromPer100g({ id, source, name, brand = '', barcode, per100g, servings = [], def = 0, defQty }) {
  const list = [];
  const seen = new Set();
  for (const s of servings) {
    if (!s || !s.grams || !(s.grams > 0)) continue;
    const key = s.label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    list.push({ label: s.label, mult: s.grams / 100, grams: s.grams });
  }
  const household = list.filter((s) => s.label !== 'g' && s.label !== 'oz').length;
  if (!seen.has('g')) list.push({ label: 'g', mult: 0.01, grams: 1 });
  if (!seen.has('oz')) list.push({ label: 'oz', mult: OZ / 100, grams: OZ });
  const d = Math.min(def, list.length - 1);
  return {
    id, source, name, brand, ...(barcode ? { barcode } : {}),
    n: tidy(per100g), servings: list, def: d,
    defQty: defQty ?? (household ? 1 : 100),
  };
}

/** Build a food whose label nutrition is "per 1 serving" (weight optional). */
export function foodFromServing({ id, source, name, brand = '', barcode, perServing, label = 'serving', grams = null, defQty = 1 }) {
  const servings = [{ label, mult: 1, ...(grams ? { grams } : {}) }];
  if (grams && label !== 'g') servings.push({ label: 'g', mult: 1 / grams, grams: 1 });
  if (grams && label !== 'oz') servings.push({ label: 'oz', mult: OZ / grams, grams: OZ });
  return { id, source, name, brand, ...(barcode ? { barcode } : {}), n: tidy(perServing), servings, def: 0, defQty };
}

export function makeEntry(food, idx, qty, date, time) {
  const s = food.servings[idx] || food.servings[0];
  const grams = gramsFor(food, idx, qty);
  return {
    id: uid('e'), ord: Date.now(), date, time, foodId: food.id,
    name: displayName(food), unit: s.label, qty, ...(grams ? { grams: Math.round(grams * 10) / 10 } : {}),
    n: nutrientsFor(food, idx, qty), src: 'app',
  };
}

export function displayName(food) {
  if (!food.brand) return food.name;
  if (food.name.toLowerCase().includes(food.brand.toLowerCase())) return food.name;
  return `${food.name} By ${food.brand}`;
}

/** "1 bottle", "0.9 serving", "4 piece", "150 g" */
export function servingText(qty, unit) {
  // Household measures from the USDA files carry their own count ("1 cup", "3 oz", "1/2 pizza"):
  // fold it into the amount so 2 x "1 cup" reads "2 cup" rather than "2 1 cup".
  const m = String(unit).match(/^(\d+(?:\.\d+)?)(?:\s*\/\s*(\d+))?\s+(\S.*)$/);
  let q = qty, label = unit;
  if (m) { const n = Number(m[1]) / (m[2] ? Number(m[2]) : 1); if (n > 0) { q = qty * n; label = m[3]; } }
  return `${Math.round(q * 100) / 100} ${label}`;
}

export function fmtQty(q) { return String(Math.round(q * 100) / 100); }

// ---------- food icons (emoji chosen by keyword; first match wins) ----------
const ICONS = [
  [/pizza/, '🍕'], [/burger|big mac|whopper/, '🍔'], [/fries|french fr/, '🍟'], [/hot ?dog|sausage|bratwurst/, '🌭'],
  [/taco/, '🌮'], [/burrito|wrap|quesadilla/, '🌯'], [/sushi|sashimi|nigiri/, '🍣'], [/ramen|pho|noodle/, '🍜'],
  [/spaghetti|pasta|lasagn|penne|macaroni|ravioli|fettuccine/, '🍝'], [/curry|korma|masala|dal\b|tikka|biryani/, '🍛'],
  [/dumpling|gyoza|potsticker|momo/, '🥟'], [/soup|stew|chili\b|broth/, '🍲'], [/salad/, '🥗'],
  [/sandwich|sub\b|panini|blt/, '🥪'], [/bagel/, '🥯'], [/croissant/, '🥐'], [/pancake|waffle/, '🥞'],
  [/chips?\b|crisps|doritos|tortilla style|pretzel/, '🫓'],
  [/protein bar|bar\b|granola/, '🍫'], [/chocolate|brownie|cocoa|fudge|m&m|reese|snickers|kit ?kat|truffle/, '🍫'],
  [/cookie|biscuit|oreo/, '🍪'], [/ice cream|gelato|froyo|sundae|frozen dessert/, '🍨'], [/cake|cupcake|pastry|muffin|sticky bun/, '🧁'],
  [/donut|doughnut/, '🍩'], [/pie\b/, '🥧'], [/candy|gummy|gummies|sour patch|skittles|lollipop/, '🍬'], [/popcorn/, '🍿'],
  [/protein (shake|powder|milk)|shake|premier protein|core power|high quality protein|whey|casein/, '🥤'],
  [/coffee|latte|espresso|cappuccino|americano|cold brew|mocha/, '☕'], [/\btea\b|chai|matcha/, '🍵'],
  [/beer|ipa\b|lager|ale\b/, '🍺'], [/wine|champagne|prosecco/, '🍷'], [/whiskey|vodka|tequila|rum\b|gin\b|cocktail|margarita|bourbon/, '🍸'],
  [/soda|cola|coke|pepsi|sprite|energy drink|red bull|monster|celsius/, '🥤'], [/juice|smoothie|lemonade/, '🧃'], [/water\b|seltzer|sparkling/, '💧'],
  [/milk\b|creamer/, '🥛'], [/yogurt|yoghurt|skyr|kefir/, '🥛'],
  [/chicken|tenders|nugget|wings?\b|poultry|turkey/, '🍗'], [/cheese|cheddar|mozzarella|parmesan|feta|brie|gouda|garlic toast/, '🧀'],
  [/(peanut|almond|cashew|nut|seed) butter/, '🥜'], [/butter\b|ghee|margarine/, '🧈'], [/egg/, '🥚'],
  [/bacon/, '🥓'], [/steak|beef|ribs|galbi|brisket|veal|lamb|bulgogi|pork|ham\b|jerky|meatball/, '🥩'],
  [/salmon|tuna|cod\b|tilapia|fish|trout|halibut|sardine/, '🐟'], [/shrimp|prawn|crab|lobster|scallop/, '🍤'],
  [/rice|risotto|pilaf/, '🍚'], [/bread|toast|baguette|roll\b|bun\b|naan|pita|tortilla/, '🍞'], [/oat|cereal|porridge|granola|muesli/, '🥣'],
  [/peanut|almond|cashew|pistachio|walnut|pecan|nuts?\b|trail mix/, '🥜'], [/bean|lentil|chickpea|hummus|tofu|edamame/, '🫘'],
  [/apple/, '🍎'], [/banana/, '🍌'], [/orange|clementine|mandarin|tangerine/, '🍊'], [/grape/, '🍇'], [/strawberr/, '🍓'],
  [/blueberr|berries|berry/, '🫐'], [/mango/, '🥭'], [/pineapple/, '🍍'], [/watermelon|melon/, '🍉'], [/peach|nectarine/, '🍑'],
  [/cherr/, '🍒'], [/pear\b/, '🍐'], [/lemon|lime/, '🍋'], [/kiwi/, '🥝'], [/coconut/, '🥥'], [/avocado|guacamole/, '🥑'],
  [/tomato|salsa|marinara/, '🍅'], [/potato|hash brown|tater/, '🥔'], [/carrot/, '🥕'], [/corn\b/, '🌽'], [/broccoli|cauliflower/, '🥦'],
  [/cucumber|pickle|zucchini/, '🥒'], [/pepper|jalape/, '🫑'], [/spinach|lettuce|kale|greens|cabbage|arugula/, '🥬'], [/mushroom/, '🍄'],
  [/onion|garlic/, '🧅'], [/olive oil|oil\b/, '🫒'], [/honey|syrup|jam|jelly/, '🍯'], [/salt\b|seasoning|spice/, '🧂'],
  [/sauce|ketchup|mayo|mustard|dressing|dip\b/, '🥫'],
];
const iconCache = new Map();
export function foodIcon(name) {
  const key = String(name || '').toLowerCase();
  let ic = iconCache.get(key);
  if (ic) return ic;
  ic = '🍴';
  for (const [re, e] of ICONS) if (re.test(key)) { ic = e; break; }
  iconCache.set(key, ic);
  return ic;
}
