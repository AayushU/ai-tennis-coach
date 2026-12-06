// Bundled USDA "common foods" databases: loader + keystroke-speed search.
//
// Two data files with the same layout:
//   { source, nutrients: [ids], groups: {code: name}, common: N,
//     foods: [[id, name, groupCode, [per-100 g values], [[label, grams]...]]...] }
//
// macros/data/usda.json (macros/tools/build-usda.py): USDA SR28, mostly single
//   ingredients and brand-name products. Ids are 5-digit NDB numbers. The first
//   `common` foods are the ones USDA uses in its dietary surveys; that is used
//   below as a "commonly eaten" prior. Required.
// macros/data/fndds.json (macros/tools/build-fndds.py): the USDA FNDDS survey
//   foods, i.e. foods "as eaten" and mixed dishes (sandwiches, pizza, burritos,
//   restaurant and fast-food items, coffee drinks). Ids are "f" + the 8-digit
//   food code; groups are WWEIA food categories. Optional: without it the
//   search simply covers SR28 only.
//
// Both are searched together. The ranking was tuned on SR28 first, and FNDDS
// is fitted around it: plain staples stay SR28, prepared dishes come from FNDDS.
//
// Pure ES module, no dependencies; works in browsers and Node 22.

const OZ_GRAMS = 28.3495;

const USDA_URL = new URL('../../data/usda.json', import.meta.url);
const FNDDS_URL = new URL('../../data/fndds.json', import.meta.url);

let db = null; // SR28: raw parsed usda.json
let fndds = null; // FNDDS: raw parsed fndds.json, or null while it is not available
let parts = { usda: null, fndds: null }; // per-file search indexes, see reindex()
let index = null; // combined search index
let loading = null; // in-flight loadUsda() promise

// ---------------------------------------------------------------- loading

/**
 * Fetch and index the databases once; later calls return the cached SR28
 * object. Rejects when usda.json cannot be read. fndds.json is best effort: a
 * failure only means that its foods are missing from the results, and the next
 * call tries again. Pass `fnddsUrl = null` to load SR28 only.
 */
export async function loadUsda(url = USDA_URL, fnddsUrl = FNDDS_URL) {
  if (db && (fndds || !fnddsUrl)) return db;
  if (!loading) {
    const main = db ? null : readJson(url).then(setUsdaData);
    const extra = fndds || !fnddsUrl ? null : readJson(fnddsUrl).then(setFnddsData).catch(() => {});
    loading = Promise.all([main, extra]).then(
      () => {
        loading = null;
        return db;
      },
      (err) => {
        loading = null; // allow a retry (e.g. the phone was offline)
        throw err;
      },
    );
  }
  return loading;
}

async function readJson(url) {
  const href = String(url);
  if (href.startsWith('file:')) {
    // Node: fetch() does not read file: URLs.
    const { readFile } = await import('node:fs/promises');
    return JSON.parse(await readFile(new URL(href), 'utf8'));
  }
  const res = await fetch(href);
  if (!res.ok) throw new Error(`USDA database: HTTP ${res.status}`);
  return res.json();
}

const isDatabase = (data) => !!data && Array.isArray(data.foods) && Array.isArray(data.nutrients);

/** Install an already-parsed SR28 database (tests, or data obtained elsewhere). */
export function setUsdaData(data) {
  if (!isDatabase(data)) throw new TypeError('setUsdaData: not a USDA database object');
  db = data;
  reindex();
}

/** Install an already-parsed FNDDS database next to SR28; null removes it again. */
export function setFnddsData(data) {
  if (data != null && !isDatabase(data)) throw new TypeError('setFnddsData: not a USDA database object');
  fndds = data ?? null;
  reindex();
}

// Rebuild what changed. Nothing is searchable before SR28 is there; the FNDDS
// part depends on SR28 too (it leaves out foods that SR28 has under the same name).
function reindex() {
  if (!db) {
    index = null;
    return;
  }
  if (!parts.usda || parts.usda.data !== db) parts = { usda: buildIndex(db), fndds: null };
  if (!fndds) parts.fndds = null;
  else if (!parts.fndds || parts.fndds.data !== fndds) parts.fndds = buildFnddsIndex(fndds, db);
  const { usda, fndds: extra } = parts;
  index = extra
    ? { entries: usda.entries.concat(extra.entries), byId: new Map([...extra.byId, ...usda.byId]) }
    : usda;
}

// ---------------------------------------------------------------- text helpers

// "McDONALD'S, Big Mac" -> "mcdonalds big mac"
function normalize(text) {
  return text
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

// Plural stemming. Two stems per word; words are "the same" when either agrees.
//   stemA: tomatoes -> tomato, berries -> berry, peaches -> peach, eggs -> egg
//   stemB: just drops one trailing "s" (cookies -> cookie)
function stemA(w) {
  if (w.length < 4) return w;
  if (w.endsWith('ies')) return w.slice(0, -3) + 'y';
  if (w.endsWith('oes')) return w.slice(0, -2);
  if (/(?:ch|sh|ss|x|z)es$/.test(w)) return w.slice(0, -2);
  return stemB(w);
}

function stemB(w) {
  if (w.length < 4 || !w.endsWith('s')) return w;
  if (w.endsWith('ss') || w.endsWith('us') || w.endsWith('is')) return w;
  return w.slice(0, -1);
}

// ---------------------------------------------------------------- ranking tables

// Words that carry no identity: an unmatched one costs nothing.
const STOP = new Set(
  ('a an and or of in on the to for from with without not no by per as at all only added ' +
    'includes including type style nfs ns usda').split(' '),
);

// Leading category labels in USDA names ("Fish, salmon", "Nuts, almonds",
// "Cheese, cheddar", "Oil, olive"): the food proper starts in the next segment.
const HEADS = new Set([
  'fish', 'nuts', 'seeds', 'cheese', 'oil', 'vegetable oil', 'cereals', 'cereals ready to eat',
  'spices', 'beverages', 'snacks', 'candies', 'mollusks', 'crustaceans', 'fast foods', 'fast food',
  'alcoholic beverage', 'restaurant', 'game meat', 'school lunch', 'usda commodity',
]);

// Boilerplate qualifier segments that should not push the interesting words back.
const NOISE_SEGMENTS = new Set([
  'broilers or fryers', 'broiler or fryers', 'all classes', 'all types', 'all varieties',
  'all commercial varieties', 'all grades', 'mature seeds', 'fluid', 'meat only', 'boneless',
  'skinless',
]);

// Preparation words: they describe how a food is served, not what it is, so an
// unmatched one costs little wherever it appears in the name.
const FORM = new Set(
  ('boiled drained roasted baked broiled grilled steamed stewed braised simmered microwaved ' +
    'heated unheated prepared salt salted unsalted enriched unenriched fortified unfortified ' +
    'commercial varieties').split(' '),
);

// Per-word nudges (keyed by stemA) towards plain staple forms and away from
// processed/derived ones. A nudge is cancelled when the query names the word,
// so "canned tuna" or "banana chips" still find what was asked for.
const WORD_BIAS = {
  raw: 1, plain: 0.5, cooked: 0.6, fresh: 0.3, whole: 0.2, regular: 0.2,
  dehydrated: -1, dried: -0.8, powder: -1, powdered: -1, canned: -0.8, frozen: -0.8,
  breaded: -1, battered: -1, fried: -0.4, imitation: -1.5, substitute: -1.5, meatless: -1,
  sweetened: -0.5, flavored: -0.5, mix: -1, concentrate: -1, condensed: -0.6,
  juice: -0.6, nectar: -0.6, syrup: -0.8, pickled: -0.8, smoked: -0.4, cured: -0.4,
  unprepared: -0.6, stuffed: -0.5, candied: -1, glazed: -0.5, sprouted: -0.5,
  infant: -2, babyfood: -3, toddler: -2,
  bran: -0.6, flour: -0.6, germ: -0.6, oil: -1.2, chip: -0.5, spread: -0.5,
  liver: -0.8, giblet: -0.8, gizzard: -0.8, heart: -0.8, kidney: -0.8, tongue: -0.8,
  brain: -0.8, feet: -0.8, tail: -0.8, neck: -0.8, variety: -0.8,
  low: -0.2, reduced: -0.2, free: -0.2, lite: -0.2, light: -0.2, diet: -0.3,
  deli: -0.5, luncheon: -0.5, prepackaged: -0.5, nugget: -0.5, tender: -0.5, roll: -0.3,
  soup: -0.5, gravy: -0.5, pie: -0.5, salad: -0.3,
};

// Staple-ingredient groups slightly ahead of prepared/branded-heavy ones.
const GROUP_BIAS = {
  '0200': -0.3, '0600': -0.5, '0700': -0.3, '0800': -0.2, '0900': 0.2, '1100': 0.2,
  '1400': -0.3, '1700': -0.3, '1800': -0.2, '1900': -0.4, '2100': -0.8, '2200': -0.5,
  '2500': -0.4, '3600': -0.8,
};

// Words with two or more capitals in a row are brand names in USDA descriptions
// ("KELLOGG'S", "McDONALD'S", "CHEERIOS"), apart from a few abbreviations.
const NOT_BRAND = new Set(['USDA', 'USA', 'NFS', 'DHA', 'ARA', 'BBQ', 'VPP', 'LS', 'LB', 'UHT', 'II', 'III']);

// Everyday staples: the entry people nearly always mean. Each gets a ranking
// bonus when the query hits its leading segment or an alias, plus optional
// comma-separated aliases for words USDA does not use ("oatmeal", "bell
// pepper", "steak"). Aliases match like extra leading name segments. Keyed by
// NDB number; unknown numbers are ignored.
const STAPLES = {
  // Dairy and eggs
  '01123': '', // Egg, whole, raw, fresh
  '01124': '', // Egg, white, raw, fresh
  '01125': '', // Egg, yolk, raw, fresh
  '01129': '', // Egg, whole, cooked, hard-boiled
  '01128': '', // Egg, whole, cooked, fried
  '01132': '', // Egg, whole, cooked, scrambled
  '01077': '', // Milk, whole, 3.25% milkfat, with added vitamin D
  '01079': '', // Milk, reduced fat, fluid, 2% milkfat, with added vitamin A and vitamin D
  '01082': '', // Milk, lowfat, fluid, 1% milkfat, with added vitamin A and vitamin D
  '01085': '', // Milk, nonfat, fluid, with added vitamin A and vitamin D (fat free or skim)
  '01001': '', // Butter, salted
  '01145': 'unsalted butter', // Butter, without salt
  '01009': '', // Cheese, cheddar
  '01026': '', // Cheese, mozzarella, whole milk
  '01028': '', // Cheese, mozzarella, part skim milk
  '01032': '', // Cheese, parmesan, grated
  '01040': '', // Cheese, swiss
  '01019': '', // Cheese, feta
  '01012': '', // Cheese, cottage, creamed, large or small curd
  '01015': '', // Cheese, cottage, lowfat, 2% milkfat
  '01017': '', // Cheese, cream
  '01116': '', // Yogurt, plain, whole milk, 8 grams protein per 8 ounce
  '01117': '', // Yogurt, plain, low fat, 12 grams protein per 8 ounce
  '01256': '', // Yogurt, Greek, plain, nonfat
  '01293': '', // Yogurt, Greek, plain, whole milk
  '01056': '', // Cream, sour, cultured
  '01053': 'heavy cream, whipping cream, double cream', // Cream, fluid, heavy whipping
  '01049': '', // Cream, fluid, half and half
  '19095': 'vanilla ice cream', // Ice creams, vanilla

  // Meat, poultry, fish
  '05062': '', // Chicken, broiler or fryers, breast, skinless, boneless, meat only, raw
  '05064': 'grilled chicken, cooked chicken', // Chicken, broilers or fryers, breast, meat only, cooked, roasted
  '05096': '', // Chicken, broilers or fryers, dark meat, thigh, meat only, raw
  '05098': '', // Chicken, broilers or fryers, thigh, meat only, cooked, roasted
  '05080': 'chicken drumstick', // Chicken, broilers or fryers, leg, meat only, raw
  '05105': '', // Chicken, broilers or fryers, wing, meat only, raw
  '23572': '', // Beef, ground, 80% lean meat / 20% fat, raw
  '23567': '', // Beef, ground, 85% lean meat / 15% fat, raw
  '23562': '', // Beef, ground, 90% lean meat / 10% fat, raw
  '23575': 'mince', // Beef, ground, 80% lean meat / 20% fat, crumbles, cooked, pan-browned
  '13451': 'steak, sirloin steak', // Beef, top sirloin, steak, separable lean and fat, trimmed to 0" fat, all grades, cooked, broiled
  '23197': 'ribeye, ribeye steak', // Beef, rib eye steak, boneless, lip-on, separable lean and fat, trimmed to 1/8" fat, all grades, cooked, grilled
  '10862': 'bacon', // Pork, cured, bacon, pre-sliced, cooked, pan-fried
  '10062': 'pork chop', // Pork, fresh, loin, top loin (chops), boneless, separable lean and fat, raw
  '10186': 'pork chop cooked', // Pork, fresh, loin, top loin (chops), boneless, separable lean and fat, cooked, pan-fried
  '10060': 'pork tenderloin', // Pork, fresh, loin, tenderloin, separable lean only, raw
  '07029': 'ham, deli ham', // Ham, sliced, regular (approximately 11% fat)
  '07064': 'sausage, breakfast sausage', // Pork sausage, link/patty, cooked, pan-fried
  '07022': 'hot dog, hotdog', // Frankfurter, beef, unheated
  '05220': 'turkey breast', // Turkey, breast, from whole bird, meat only, roasted
  '05305': '', // Ground turkey, raw
  '05306': '', // Ground turkey, cooked
  '15236': '', // Fish, salmon, Atlantic, farmed, raw
  '15237': 'cooked salmon, grilled salmon, baked salmon', // Fish, salmon, Atlantic, farmed, cooked, dry heat
  '15121': 'tuna, canned tuna', // Fish, tuna, light, canned in water, drained solids
  '15126': 'canned tuna, albacore', // Fish, tuna, white, canned in water, drained solids
  '15149': 'shrimp, prawns', // Crustaceans, shrimp, mixed species, raw (may have been previously frozen)
  '15151': 'cooked shrimp, prawns', // Crustaceans, shrimp, mixed species, cooked, moist heat (may have been previously frozen)
  '15015': '', // Fish, cod, Atlantic, raw
  '15261': '', // Fish, tilapia, raw

  // Grains, bread, pasta
  '20045': 'white rice, cooked rice, steamed rice', // Rice, white, long-grain, regular, enriched, cooked
  '20044': 'white rice raw, uncooked rice, dry rice', // Rice, white, long-grain, regular, raw, enriched
  '20037': '', // Rice, brown, long-grain, cooked
  '20036': '', // Rice, brown, long-grain, raw
  '20121': 'spaghetti, cooked pasta, macaroni, penne, noodles', // Pasta, cooked, enriched, without added salt
  '20120': 'spaghetti dry, dry pasta, uncooked pasta', // Pasta, dry, enriched
  '18069': 'white bread, toast', // Bread, white, commercially prepared (includes soft bread crumbs)
  '18075': 'whole wheat bread, wholemeal bread, brown bread', // Bread, whole-wheat, commercially prepared
  '08120': 'oats, rolled oats, porridge oats', // Cereals, oats, regular and quick, not fortified, dry
  '08121': 'oatmeal, porridge', // Cereals, oats, regular and quick, unenriched, cooked with water (includes boiling and microwaving), without salt
  '20137': '', // Quinoa, cooked
  '20035': 'quinoa dry, quinoa raw', // Quinoa, uncooked
  '20081': 'flour, all purpose flour, plain flour', // Wheat flour, white, all-purpose, enriched, bleached
  '18364': 'flour tortilla, wrap', // Tortillas, ready-to-bake or -fry, flour, refrigerated
  '18363': 'corn tortilla', // Tortillas, ready-to-bake or -fry, corn
  '18001': 'bagel', // Bagels, plain, enriched, with calcium propionate (includes onion, poppy, sesame)
  '20029': '', // Couscous, cooked

  // Fruit
  '09040': '', // Bananas, raw
  '09003': 'apple', // Apples, raw, with skin
  '09200': '', // Oranges, raw, all commercial varieties
  '09316': '', // Strawberries, raw
  '09050': '', // Blueberries, raw
  '09302': '', // Raspberries, raw
  '09132': 'grapes', // Grapes, red or green (European type, such as Thompson seedless), raw
  '09326': '', // Watermelon, raw
  '09176': '', // Mangos, raw
  '09266': '', // Pineapple, raw, all varieties
  '09150': 'lemon', // Lemons, raw, without peel
  '09159': '', // Limes, raw
  '09236': 'peach', // Peaches, yellow, raw
  '09252': '', // Pears, raw
  '09037': '', // Avocados, raw, all commercial varieties
  '09298': '', // Raisins, seedless
  '09070': 'cherries', // Cherries, sweet, raw
  '09148': 'kiwi', // Kiwifruit, green, raw
  '09181': 'cantaloupe, melon', // Melons, cantaloupe, raw
  '09209': 'orange juice, oj', // Orange juice, chilled, includes from concentrate
  '09016': 'apple juice', // Apple juice, canned or bottled, unsweetened, without added ascorbic acid
  '09193': 'olives, black olives', // Olives, ripe, canned (small-extra large)

  // Vegetables
  '11090': '', // Broccoli, raw
  '11091': '', // Broccoli, cooked, boiled, drained, without salt
  '11457': '', // Spinach, raw
  '11124': '', // Carrots, raw
  '11529': 'tomato', // Tomatoes, red, ripe, raw, year round average
  '11352': 'potato', // Potatoes, flesh and skin, raw
  '11674': 'baked potato, jacket potato', // Potatoes, baked, flesh and skin, without salt
  '11367': 'boiled potato', // Potatoes, boiled, cooked without skin, flesh, without salt
  '11507': 'sweet potato, yam', // Sweet potato, raw, unprepared
  '11508': 'baked sweet potato', // Sweet potato, cooked, baked in skin, flesh, without salt
  '11282': '', // Onions, raw
  '11291': 'scallions, green onion, spring onion', // Onions, spring or scallions (includes tops and bulb), raw
  '11215': '', // Garlic, raw
  '11251': 'romaine lettuce, lettuce', // Lettuce, cos or romaine, raw
  '11252': 'iceberg lettuce', // Lettuce, iceberg (includes crisphead types), raw
  '11205': '', // Cucumber, with peel, raw
  '11821': 'bell pepper, red bell pepper, capsicum', // Peppers, sweet, red, raw
  '11333': 'bell pepper, green bell pepper, capsicum', // Peppers, sweet, green, raw
  '11260': 'mushrooms', // Mushrooms, white, raw
  '11167': 'corn, sweet corn, sweetcorn', // Corn, sweet, yellow, raw
  '11304': 'peas, green peas', // Peas, green, raw
  '11052': 'green beans, string beans', // Beans, snap, green, raw
  '11135': '', // Cauliflower, raw
  '11477': 'zucchini, courgette', // Squash, summer, zucchini, includes skin, raw
  '11233': '', // Kale, raw
  '11143': '', // Celery, raw
  '11109': '', // Cabbage, raw
  '11011': '', // Asparagus, raw
  '11098': '', // Brussels sprouts, raw
  '11209': 'aubergine', // Eggplant, raw
  '11216': 'ginger', // Ginger root, raw
  '11165': 'cilantro, coriander', // Coriander (cilantro) leaves, raw

  // Legumes, nuts, seeds
  '16015': 'black beans', // Beans, black, mature seeds, cooked, boiled, without salt
  '16057': 'chickpeas, garbanzo beans', // Chickpeas (garbanzo beans, bengal gram), mature seeds, cooked, boiled, without salt
  '16070': 'lentils, cooked lentils', // Lentils, mature seeds, cooked, boiled, without salt
  '16033': 'kidney beans', // Beans, kidney, red, mature seeds, cooked, boiled, without salt
  '16043': 'pinto beans', // Beans, pinto, mature seeds, cooked, boiled, without salt
  '16427': '', // Tofu, raw, regular, prepared with calcium sulfate
  '16426': '', // Tofu, raw, firm, prepared with calcium sulfate
  '16098': '', // Peanut butter, smooth style, with salt
  '16090': 'peanuts, roasted peanuts', // Peanuts, all types, dry-roasted, with salt
  '12061': '', // Nuts, almonds
  '12155': 'walnuts', // Nuts, walnuts, english
  '12087': 'cashews', // Nuts, cashew nuts, raw
  '12142': '', // Nuts, pecans
  '12151': 'pistachios', // Nuts, pistachio nuts, raw
  '12195': '', // Nuts, almond butter, plain, without salt added
  '12006': 'chia', // Seeds, chia seeds, dried
  '12220': 'flax, flax seeds, linseed', // Seeds, flaxseed
  '12036': 'sunflower seeds', // Seeds, sunflower seed kernels, dried
  '16158': '', // Hummus, commercial
  '11212': '', // Edamame, frozen, prepared
  '16120': 'soy milk', // Soymilk, original and vanilla, unfortified
  '14091': '', // Beverages, almond milk, unsweetened, shelf stable

  // Fats, sweeteners, condiments
  '04053': '', // Oil, olive, salad or cooking
  '04582': 'vegetable oil', // Oil, canola
  '04047': '', // Oil, coconut
  '04025': 'mayonnaise, mayo', // Salad dressing, mayonnaise, regular
  '19296': '', // Honey
  '19335': 'sugar, white sugar', // Sugars, granulated
  '19334': 'brown sugar', // Sugars, brown
  '19353': 'maple syrup', // Syrups, maple
  '19297': 'jam', // Jams and preserves
  '11935': 'ketchup', // Catsup
  '02046': '', // Mustard, prepared, yellow
  '16123': 'soy sauce', // Soy sauce made from soy and wheat (shoyu)
  '06164': 'salsa', // Sauce, salsa, ready-to-serve
  '06931': 'pasta sauce, marinara', // Sauce, pasta, spaghetti/marinara, ready-to-serve
  '02047': '', // Salt, table
  '02030': 'black pepper', // Spices, pepper, black

  // Drinks, snacks, fast food
  '14209': 'coffee', // Beverages, coffee, brewed, prepared with tap water
  '14355': 'tea, black tea', // Beverages, tea, black, brewed, prepared with tap water
  '14411': 'water', // Beverages, water, tap, drinking
  '14148': 'cola, soda, coke', // Beverages, carbonated, cola, regular
  '14003': 'beer', // Alcoholic beverage, beer, regular, all
  '14096': 'red wine, wine', // Alcoholic beverage, wine, table, red
  '14106': 'white wine', // Alcoholic beverage, wine, table, white
  '14066': 'whey protein, protein powder', // Beverages, Protein powder whey based
  '19904': 'dark chocolate', // Chocolate, dark, 70-85% cacao solids
  '19120': 'milk chocolate, chocolate', // Candies, milk chocolate
  '19411': 'potato chips, crisps', // Snacks, potato chips, plain, salted
  '19034': '', // Snacks, popcorn, air-popped
  '21299': 'pizza, cheese pizza', // Fast Food, Pizza Chain, 14" pizza, cheese topping, regular crust
  '21138': 'french fries, fries', // Fast foods, potato, french fried in vegetable oil
  '21107': 'hamburger, burger', // Fast foods, hamburger; single, regular patty; plain
  '21089': '', // Fast foods, cheeseburger; single, regular patty; plain
};

// Everyday names that FNDDS does not use: [pattern on the FNDDS name, aliases].
// Aliases match like extra leading name segments, as they do for the staples,
// but without the staple bonus: they only make a family of dishes findable
// under the name people type. FNDDS has no entry for some dishes at all; the
// closest one stands in ("Chicken curry" for chicken tikka masala).
const SURVEY_ALIASES = [
  [/^(Hamburger|Cheeseburger),/, 'burger'],
  [/^Potato, french fries/, 'fries'],
  [/^Potato tots/, 'tater tots'],
  [/^Egg sandwich on (English muffin|biscuit|croissant|bagel|griddle)/, 'breakfast sandwich'],
  [/^(Sausage|Bacon|Ham) (biscuit|English muffin|griddle\/pancake) sandwich/, 'breakfast sandwich'],
  [/^Bacon, lettuce, tomato sandwich/, 'blt'],
  [/^Peanut butter and jelly sandwich/, 'pbj, pb j'],
  [/^Cheese steak sandwich/, 'philly cheesesteak, cheesesteak'],
  [/^Chicken or turkey salad/, 'chicken salad'],
  [/^Macaroni or noodles with cheese/, 'mac and cheese, macaroni and cheese, mac n cheese'],
  [/^Pasta with tomato-based sauce and meat/, 'spaghetti bolognese, bolognese'],
  [/^Meat loaf/, 'meatloaf'],
  [/shish kabob/, 'kebab'],
  [/^Chicken curry/, 'chicken tikka masala, tikka masala, butter chicken'],
  [/^Doughnut/, 'donut'],
  [/^Milk shake/, 'milkshake'],
  [/^Soft drink, /, 'soda'],
  [/^Soft drink, cola/, 'coke'],
  [/^Frozen coffee drink/, 'frappuccino, frappe'],
  [/^Tea, bubble/, 'boba'],
];

const TEXT_WEIGHT = 10; // weight of the query/name match (0..1) against the biases
const BRAND_PENALTY = 4;
const COMMON_BONUS = 0.8;
const STAPLE_BONUS = 2.5;
const ALIAS_WEIGHT = 1.05; // an alias hit edges out an equally good name hit
const SURVEY_ALIAS_WEIGHT = 0.9; // FNDDS aliases weigh less, so the SR28 staple of the same name stays first
// Cost of name words the query did not ask for. Early ones change what the food
// is ("Egg, duck", "Pepper, banana"), later ones only qualify it.
const EXTRA_WORD_PENALTY = 0.12;
const EARLY_WORD_PENALTY = 0.6;
const HEAD_WORD_PENALTY = 0.2; // per unmatched word of a category head ("Cheese, cream" for "cream")
const MAX_EXTRA_PENALTY = 2.5;
// The query hits nothing in the leading segment, so the food is really something
// else ("Cheese, mozzarella, whole milk" for "whole milk", "Bagels, onion" for "onion").
const LEAD_MISS_PENALTY = 1.2;
const SEGMENT_WEIGHTS = [1, 0.85, 0.72, 0.62, 0.54, 0.48, 0.44, 0.4];

// ---------------------------------------------------------------- index

const isBrandWord = (raw) => /[A-Z]{2}/.test(raw) && !NOT_BRAND.has(raw.replace(/[^A-Za-z]/g, ''));
const rawWords = (name) => name.split(/[\s,;()/]+/);

// Every word that occurs in ordinary (not ALL-CAPS) spelling somewhere in the
// database. A brand is only "named" by a query word outside this vocabulary:
// "cheerios" names CHEERIOS, but "rice" does not name CREAM OF RICE.
function genericVocabulary(foods) {
  const vocabulary = new Set();
  for (const food of foods) {
    for (const raw of rawWords(food[1])) {
      if (isBrandWord(raw)) continue;
      for (const word of normalize(raw).split(' ')) if (word) vocabulary.add(stemB(word));
    }
  }
  return vocabulary;
}

// null for a generic food; otherwise the words that identify the brand (maybe none).
function brandWords(name, vocabulary) {
  let out = null;
  for (const raw of rawWords(name)) {
    if (!isBrandWord(raw)) continue;
    out ||= [];
    for (const word of normalize(raw).split(' ')) {
      if (word.length > 1 && !vocabulary.has(stemB(word))) out.push(word);
    }
  }
  return out;
}

// One entry per food; every per-word array has one slot per searchable word
// (alias words first, then the words of the name). `prior` is the food's
// starting bias, `aliases` a comma-separated list or undefined, `staple` marks
// an everyday staple, `brands` comes from brandWords()/surveyBrandWords() and
// `survey` selects the FNDDS naming conventions.
function indexFood(name, prior, aliases, staple, brands, survey) {
  const words = [];
  const seg = []; // segment number, for "how much of this segment did the query cover"
  const weight = []; // position weight: 1 for the first segment, falling off after
  const sized = []; // 1 when the word counts towards its segment's size
  const cost = []; // penalty when the query does not match the word
  const biasOf = []; // WORD_BIAS of the word (first occurrence only)
  const headWord = []; // 1 for the words of a leading category label
  const wordBias = survey ? SURVEY_WORD_BIAS : WORD_BIAS;
  let segNo = 0;

  if (aliases) {
    for (const alias of aliases.split(',')) {
      const text = normalize(alias);
      if (!text) continue;
      for (const word of text.split(' ')) {
        words.push(word);
        seg.push(segNo);
        weight.push(survey ? SURVEY_ALIAS_WEIGHT : ALIAS_WEIGHT);
        sized.push(1);
        cost.push(0);
        biasOf.push(0);
        headWord.push(0);
      }
      segNo++;
    }
  }

  const aliasSegs = segNo;
  let leadSeg = -1; // the first name segment that is not a category head or boilerplate
  const seenBias = new Set();
  let position = 0; // segment position, not counting category heads and boilerplate
  const segments = name.split(/[,;]/).map(normalize);
  for (let s = 0; s < segments.length; s++) {
    const text = segments[s];
    if (!text) continue;
    const isHead = s === 0 && segments.length > 1 && (HEADS.has(text) || (survey && SURVEY_HEADS.has(text)));
    const surveyNoise = survey && s > 0 && SURVEY_NOISE.test(text);
    if (surveyNoise && !SURVEY_UNSPECIFIED.test(text)) prior -= SURVEY_QUALIFIER_PENALTY;
    if (survey && position === 1 && text.startsWith('no ')) prior -= SURVEY_ABSENT_PENALTY;
    const transparent = isHead || surveyNoise || NOISE_SEGMENTS.has(text);
    const base = SEGMENT_WEIGHTS[Math.min(position, SEGMENT_WEIGHTS.length - 1)];
    const parts = text.split(' ');
    for (let k = 0; k < parts.length; k++) {
      const word = parts[k];
      const stem = stemA(word);
      let bias = wordBias[stem];
      if (bias === undefined || seenBias.has(stem)) bias = 0;
      else if (bias > 0 && surveyNoise && text.startsWith('from ')) bias = 0; // "from raw": cooked from, not served
      else seenBias.add(stem);
      prior += bias;

      let unmatchedCost = 0;
      const filler = transparent || STOP.has(word);
      if (isHead) {
        unmatchedCost = HEAD_WORD_PENALTY;
      } else if (!filler) {
        unmatchedCost = EXTRA_WORD_PENALTY;
        if (position <= 1 && wordBias[stem] === undefined && !FORM.has(stem)) {
          unmatchedCost += EARLY_WORD_PENALTY;
        }
      }
      words.push(word);
      seg.push(segNo);
      weight.push(base - 0.04 * Math.min(k, 3));
      sized.push(filler ? 0 : 1);
      cost.push(unmatchedCost);
      biasOf.push(bias);
      headWord.push(isHead ? 1 : 0);
    }
    if (!transparent) {
      if (leadSeg < 0) leadSeg = segNo;
      position++;
    }
    segNo++;
  }
  if (leadSeg < 0) leadSeg = segNo - 1;

  const stemsA = words.map(stemA);
  const stemsB = words.map(stemB);
  return {
    words, stemsA, stemsB, seg, weight, sized, cost, biasOf, headWord, prior,
    segCount: segNo,
    aliasSegs,
    leadSeg,
    staple,
    // ' word word ' strings for a fast "could this token match at all" rejection test
    hayRaw: ' ' + words.join(' ') + ' ',
    hayA: ' ' + stemsA.join(' ') + ' ',
    hayB: ' ' + stemsB.join(' ') + ' ',
    brands,
  };
}

// Index of one data file: `entries` are the searchable foods (each remembers
// its file and row), `byId` finds any food of the file by id.
function buildIndex(data) {
  const common = Number.isInteger(data.common) ? data.common : 0;
  const vocabulary = genericVocabulary(data.foods);
  const byId = new Map();
  const entries = data.foods.map((row, i) => {
    const [ndbNo, name, group] = row;
    byId.set(ndbNo, { data, row });
    const prior = (i < common ? COMMON_BONUS : 0) + (GROUP_BIAS[group] || 0);
    const aliases = STAPLES[ndbNo];
    const entry = indexFood(name, prior, aliases, aliases !== undefined, brandWords(name, vocabulary), false);
    entry.data = data;
    entry.row = row;
    return entry;
  });
  return { data, byId, entries };
}

// ---------------------------------------------------------------- FNDDS index

// FNDDS names are plainer than SR28 ones ("Cheeseburger, NFS", "Pizza with
// pepperoni, from restaurant or fast food, thin crust"), so scored like SR28
// they would crowd the single-ingredient staples out. Three things keep the two
// files in balance: no "commonly eaten" bonus (every FNDDS food is a survey
// food), a per-category bias (below), and leaving out the FNDDS foods that SR28
// already has under the same name.

// Bias by WWEIA food category, [first code, last code, bias]; first match wins.
// Down where FNDDS repeats SR28's commodities ("Milk, whole", "Banana, raw",
// "Rice, white, cooked, made with butter"), up where it has the dishes SR28
// lacks, and nothing for the rest (snacks, sweets, drinks).
const SURVEY_GROUP_BIAS = [
  [1402, 1402, 0], // milk shakes
  [1002, 1904, -1], // milk, cheese, yogurt
  [2204, 2204, 0], // chicken patties, nuggets and tenders
  [2502, 2502, -0.6], // eggs and omelets
  [2002, 2806, -1], // meat, poultry, fish, cold cuts, legumes, nuts
  [3002, 3808, 0.2], // mixed dishes, pizza, burgers, sandwiches, soups
  [4404, 4404, 0.3], // pancakes, waffles, French toast
  [4002, 4804, -1], // rice, pasta, bread, cereal
  [6410, 6410, -0.3], // lettuce and lettuce salads
  [6430, 6432, 0.3], // fried vegetables, coleslaw and other salads
  [6804, 6806, 0], // french fries, mashed potatoes
  [6002, 6802, -1], // fruit, vegetables, plain potatoes
  [7220, 7220, 0.3], // smoothies
  [7002, 7008, -1], // juice
  [7702, 7804, -1], // water
  [8002, 8806, -0.8], // fats, condiments, sauces, sugars
  [9802, 9999, -0.8], // powders, uncategorised ingredients
];

function surveyGroupBias(code) {
  const n = Number(code);
  for (const [first, last, bias] of SURVEY_GROUP_BIAS) if (n >= first && n <= last) return bias;
  return 0;
}

// WORD_BIAS plus the FNDDS vocabulary. "NFS" (not further specified) marks the
// catch-all entry of a dish, which is the one to offer first; school-lunch and
// baby versions are rarely the ones meant.
const SURVEY_WORD_BIAS = { ...WORD_BIAS, nfs: 0.5, school: -2, baby: -2 };

// Leading category labels that only FNDDS uses ("Soft drink, cola"), see HEADS.
const SURVEY_HEADS = new Set(['soft drink']);

// Qualifier segments that say where a food came from or what was left on the
// plate, not what it is: "NFS", "NS as to type of crust", "from restaurant or
// fast food", "fast food / restaurant", "from frozen", "skin not eaten", "lean
// and fat eaten". Tested on normalized segments other than the first.
const SURVEY_NOISE = /^(?:nfs$|ns as to |from |(?:fast food|restaurant|fast food restaurant)$)|(?: |^)eaten$/;
// ... of which these two say nothing at all. The others cost a hair (a tie-break), so
// that plain "Coleslaw" comes before "Coleslaw, fast food / restaurant".
const SURVEY_UNSPECIFIED = /^(?:nfs$|ns as to )/;
const SURVEY_QUALIFIER_PENALTY = 0.01;
// The variant that lacks the usual main ingredient ("Pizza, no cheese",
// "Dumpling, no meat") goes after the regular ones.
const SURVEY_ABSENT_PENALTY = 0.3;

// FNDDS names a product by putting it in parentheses after a generic
// description: "Cheeseburger (McDonalds)", "Energy drink (Red Bull)". Lower-case
// parentheses are ordinary qualifiers ("Milk, reduced fat (2%)").
const SURVEY_BRAND = /\(([A-Z][^)]*)\)/g;

function surveyVocabulary(foods) {
  const vocabulary = new Set();
  for (const food of foods) {
    for (const word of normalize(food[1].replace(SURVEY_BRAND, ' ')).split(' ')) if (word) vocabulary.add(stemB(word));
  }
  return vocabulary;
}

// Like brandWords(): null for a generic food, otherwise the words that identify the brand.
function surveyBrandWords(name, vocabulary) {
  let out = null;
  for (const [, brand] of name.matchAll(SURVEY_BRAND)) {
    out ||= [];
    for (const word of normalize(brand).split(' ')) {
      if (word.length > 1 && !vocabulary.has(stemB(word))) out.push(word);
    }
  }
  return out;
}

// Filler words that do not change what a name says. Unlike STOP this keeps the
// negations: "custard filled, iced" and "custard filled, not iced" differ.
const KEY_FILLER = new Set('a an and or of in on the to for from with by per as at type style nfs ns usda'.split(' '));

// What a name says, whatever the word order, plurals and filler words:
// "Bananas, raw" and "Banana, raw" have the same key, and so do
// "McDONALD'S, BIG MAC" and "Big Mac (McDonalds)".
function nameKey(name) {
  const stems = new Set();
  for (const word of normalize(name).split(' ')) if (word && !KEY_FILLER.has(word)) stems.add(stemA(word));
  return [...stems].sort().join(' ');
}

function surveyAliases(name) {
  let out;
  for (const [pattern, aliases] of SURVEY_ALIASES) if (pattern.test(name)) out = out ? out + ', ' + aliases : aliases;
  return out;
}

function buildFnddsIndex(data, sr28) {
  const taken = new Set(sr28.foods.map((food) => nameKey(food[1])));
  const vocabulary = surveyVocabulary(data.foods);
  const byId = new Map();
  const entries = [];
  for (const row of data.foods) {
    const [id, name, group] = row;
    byId.set(id, { data, row });
    if (taken.has(nameKey(name))) continue; // SR28 has this very food: one result is enough
    const entry = indexFood(name, surveyGroupBias(group), surveyAliases(name), false, surveyBrandWords(name, vocabulary), true);
    entry.data = data;
    entry.row = row;
    entries.push(entry);
  }
  return { data, byId, entries };
}

// ---------------------------------------------------------------- search

function parseQuery(query) {
  const seen = new Set();
  const tokens = [];
  for (const raw of normalize(String(query ?? '')).split(' ')) {
    if (!raw || seen.has(raw)) continue;
    seen.add(raw);
    const a = stemA(raw);
    const b = stemB(raw);
    tokens.push({
      raw,
      a,
      b,
      exactOnly: /^\d+$/.test(raw), // "2" (as in 2% milk) should not match "25" or "2000"
      needleRaw: ' ' + raw,
      needleA: ' ' + a + ' ',
      needleB: ' ' + b + ' ',
    });
  }
  return tokens;
}

// 0 = no match, 1 = same word (modulo plural), in between = the word starts with
// the token as typed ("chick" -> "chicken"; but not "peas" -> "pears").
function matchQuality(token, word, a, b) {
  if (a === token.a || b === token.b) return 1;
  if (!token.exactOnly && word.startsWith(token.raw)) return 0.6 + 0.3 * (token.raw.length / word.length);
  return 0;
}

function mayMatch(entry, token) {
  return (
    (!token.exactOnly && entry.hayRaw.includes(token.needleRaw)) ||
    entry.hayA.includes(token.needleA) ||
    entry.hayB.includes(token.needleB)
  );
}

function scoreEntry(entry, tokens, scratch) {
  const { words, stemsA, stemsB, seg, weight, sized, cost, biasOf } = entry;
  const n = words.length;
  const nt = tokens.length;
  const { quality, segSize, segHits } = scratch;

  // Which words does the query hit, and how well?
  let prior = entry.prior;
  let extras = 0;
  let leadQuality = 0; // best hit in an alias or in the leading segment of the name
  for (let s = 0; s < entry.segCount; s++) segSize[s] = segHits[s] = 0;
  for (let k = 0; k < n; k++) {
    let hit = false;
    for (let t = 0; t < nt; t++) {
      const q = matchQuality(tokens[t], words[k], stemsA[k], stemsB[k]);
      quality[k * nt + t] = q;
      if (q > 0) hit = true;
    }
    if (hit) {
      segSize[seg[k]]++;
      segHits[seg[k]]++;
      if (seg[k] <= entry.leadSeg && !entry.headWord[k]) {
        for (let t = 0; t < nt; t++) if (quality[k * nt + t] > leadQuality) leadQuality = quality[k * nt + t];
      }
      prior -= biasOf[k]; // the user asked for this word: no nudge either way
    } else {
      segSize[seg[k]] += sized[k];
      extras += cost[k];
    }
  }

  // Each token scores by its best word: early in the name, in a segment the
  // query covers completely ("Egg" beats "Egg substitute", "Rice" beats "Rice bran").
  let text = 0;
  for (let t = 0; t < nt; t++) {
    let best = 0;
    for (let k = 0; k < n; k++) {
      const q = quality[k * nt + t];
      if (q === 0) continue;
      const coverage = segHits[seg[k]] / segSize[seg[k]];
      const s = q * weight[k] * (0.7 + 0.3 * coverage);
      if (s > best) best = s;
    }
    if (best === 0) return -Infinity;
    text += best;
  }

  let score = (TEXT_WEIGHT * text) / nt + prior - Math.min(extras, MAX_EXTRA_PENALTY);

  if (leadQuality === 0) score -= LEAD_MISS_PENALTY;
  else if (entry.staple) score += STAPLE_BONUS * leadQuality * leadQuality;

  // Brand-name products rank below generic foods unless the query names the brand.
  if (entry.brands) {
    let named = false;
    for (let t = 0; t < nt && !named; t++) {
      const { raw, b } = tokens[t];
      if (raw.length < 2) continue;
      named = entry.brands.some((brand) => brand.startsWith(raw) || brand.startsWith(b));
    }
    if (!named) score -= BRAND_PENALTY;
  }
  return score;
}

/**
 * Search the bundled databases (SR28, plus FNDDS when it is loaded). Every
 * query token must match the start of some word in the food name (or one of
 * its aliases). Returns up to `limit` app food objects, best first; [] until
 * the SR28 database is loaded.
 */
export function searchUsda(query, limit = 30) {
  if (!index) return [];
  const tokens = parseQuery(query);
  if (tokens.length === 0 || !(limit > 0)) return [];

  const { entries } = index;
  const nt = tokens.length;
  const scratch = { quality: [], segSize: [], segHits: [] };
  const hits = [];
  outer: for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    for (let t = 0; t < nt; t++) {
      if (!mayMatch(entry, tokens[t])) continue outer;
    }
    const score = scoreEntry(entry, tokens, scratch);
    if (score > -Infinity) hits.push({ i, score });
  }
  hits.sort((x, y) => y.score - x.score || x.i - y.i);
  if (hits.length > limit) hits.length = Math.floor(limit);
  return hits.map((h) => toFood(entries[h.i]));
}

/**
 * Look up one food by its id in the data files (SR28 NDB number '01001', FNDDS
 * 'f27510155') or by app id ('usda:01001', 'usda:f27510155'); null if unknown.
 */
export function usdaFoodById(id) {
  if (!index || id == null) return null;
  return toFood(index.byId.get(String(id).replace(/^usda:/, '')));
}

// ---------------------------------------------------------------- app food shape

// `ref` is anything that carries a data file and one of its rows.
function toFood(ref) {
  if (!ref) return null;
  const { data } = ref;
  const [ndbNo, name, group, values, portions] = ref.row;
  const per100g = {};
  const keys = data.nutrients;
  for (let k = 0; k < values.length && k < keys.length; k++) {
    if (values[k] != null) per100g[keys[k]] = values[k];
  }
  const servings = [];
  for (const [label, grams] of portions || []) servings.push({ label, grams });
  servings.push({ label: 'g', grams: 1 }, { label: 'oz', grams: OZ_GRAMS });
  return {
    id: 'usda:' + ndbNo,
    source: 'usda',
    name,
    brand: '',
    group: (data.groups && data.groups[group]) || '',
    servings,
    defaultServing: 0,
    per100g,
  };
}
