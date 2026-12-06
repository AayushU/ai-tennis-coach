// Nutrient catalogue. `csv` is the exact column header used by MacroFactor exports,
// `off` is the Open Food Facts nutriment key (values there are in grams per 100 g unless noted),
// `dv` is a reference daily amount used for the micronutrient screens (adult, 2,000 kcal diet).

export const NUTRIENTS = [
  // id, label, unit, group, csv header, off key, dv
  ['kcal', 'Calories', 'kcal', 'macro', 'Calories (kcal)', 'energy-kcal', 2000],
  ['protein', 'Protein', 'g', 'macro', 'Protein (g)', 'proteins', 50],
  ['fat', 'Fat', 'g', 'macro', 'Fat (g)', 'fat', 78],
  ['carbs', 'Carbs', 'g', 'macro', 'Carbs (g)', 'carbohydrates', 275],
  ['alcohol', 'Alcohol', 'g', 'macro', 'Alcohol (g)', 'alcohol', null],

  ['fiber', 'Fiber', 'g', 'carbs', 'Fiber (g)', 'fiber', 28],
  ['starch', 'Starch', 'g', 'carbs', 'Starch (g)', 'starch', null],
  ['sugars', 'Sugars', 'g', 'carbs', 'Sugars (g)', 'sugars', null],
  ['sugarsAdded', 'Sugars Added', 'g', 'carbs', 'Sugars Added (g)', 'added-sugars', 50],

  ['satFat', 'Saturated Fat', 'g', 'fats', 'Saturated Fat (g)', 'saturated-fat', 20],
  ['monoFat', 'Monounsaturated Fat', 'g', 'fats', 'Monounsaturated Fat (g)', 'monounsaturated-fat', null],
  ['polyFat', 'Polyunsaturated Fat', 'g', 'fats', 'Polyunsaturated Fat (g)', 'polyunsaturated-fat', null],
  ['transFat', 'Trans Fat', 'g', 'fats', 'Trans Fat (g)', 'trans-fat', null],
  ['omega3', 'Omega-3', 'g', 'fats', 'Omega-3 (g)', 'omega-3-fat', 1.6],
  ['omega3ALA', 'Omega-3 ALA', 'g', 'fats', 'Omega-3 ALA (g)', 'alpha-linolenic-acid', null],
  ['omega3DHA', 'Omega-3 DHA', 'g', 'fats', 'Omega-3 DHA (g)', 'docosahexaenoic-acid', null],
  ['omega3EPA', 'Omega-3 EPA', 'g', 'fats', 'Omega-3 EPA (g)', 'eicosapentaenoic-acid', null],
  ['omega6', 'Omega-6', 'g', 'fats', 'Omega-6 (g)', 'omega-6-fat', 17],
  ['cholesterol', 'Cholesterol', 'mg', 'fats', 'Cholesterol (mg)', 'cholesterol', 300],

  ['cysteine', 'Cysteine', 'g', 'protein', 'Cysteine (g)', null, null],
  ['histidine', 'Histidine', 'g', 'protein', 'Histidine (g)', null, null],
  ['isoleucine', 'Isoleucine', 'g', 'protein', 'Isoleucine (g)', null, null],
  ['leucine', 'Leucine', 'g', 'protein', 'Leucine (g)', null, null],
  ['lysine', 'Lysine', 'g', 'protein', 'Lysine (g)', null, null],
  ['methionine', 'Methionine', 'g', 'protein', 'Methionine (g)', null, null],
  ['phenylalanine', 'Phenylalanine', 'g', 'protein', 'Phenylalanine (g)', null, null],
  ['threonine', 'Threonine', 'g', 'protein', 'Threonine (g)', null, null],
  ['tryptophan', 'Tryptophan', 'g', 'protein', 'Tryptophan (g)', null, null],
  ['tyrosine', 'Tyrosine', 'g', 'protein', 'Tyrosine (g)', null, null],
  ['valine', 'Valine', 'g', 'protein', 'Valine (g)', null, null],

  ['vitA', 'Vitamin A', 'mcg', 'vitamins', 'Vitamin A (mcg)', 'vitamin-a', 900],
  ['b1', 'B1, Thiamine', 'mg', 'vitamins', 'B1, Thiamine (mg)', 'vitamin-b1', 1.2],
  ['b2', 'B2, Riboflavin', 'mg', 'vitamins', 'B2, Riboflavin (mg)', 'vitamin-b2', 1.3],
  ['b3', 'B3, Niacin', 'mg', 'vitamins', 'B3, Niacin (mg)', 'vitamin-pp', 16],
  ['b5', 'B5, Pantothenic Acid', 'mg', 'vitamins', 'B5, Pantothenic Acid (mg)', 'pantothenic-acid', 5],
  ['b6', 'B6, Pyridoxine', 'mg', 'vitamins', 'B6, Pyridoxine (mg)', 'vitamin-b6', 1.7],
  ['b12', 'B12, Cobalamin', 'mcg', 'vitamins', 'B12, Cobalamin (mcg)', 'vitamin-b12', 2.4],
  ['folate', 'Folate', 'mcg', 'vitamins', 'Folate (mcg)', 'vitamin-b9', 400],
  ['vitC', 'Vitamin C', 'mg', 'vitamins', 'Vitamin C (mg)', 'vitamin-c', 90],
  ['vitD', 'Vitamin D', 'mcg', 'vitamins', 'Vitamin D (mcg)', 'vitamin-d', 20],
  ['vitE', 'Vitamin E', 'mg', 'vitamins', 'Vitamin E (mg)', 'vitamin-e', 15],
  ['vitK', 'Vitamin K', 'mcg', 'vitamins', 'Vitamin K (mcg)', 'vitamin-k', 120],
  ['choline', 'Choline', 'mg', 'vitamins', 'Choline (mg)', 'choline', 550],

  ['calcium', 'Calcium', 'mg', 'minerals', 'Calcium (mg)', 'calcium', 1300],
  ['copper', 'Copper', 'mg', 'minerals', 'Copper (mg)', 'copper', 0.9],
  ['iron', 'Iron', 'mg', 'minerals', 'Iron (mg)', 'iron', 18],
  ['magnesium', 'Magnesium', 'mg', 'minerals', 'Magnesium (mg)', 'magnesium', 420],
  ['manganese', 'Manganese', 'mg', 'minerals', 'Manganese (mg)', 'manganese', 2.3],
  ['phosphorus', 'Phosphorus', 'mg', 'minerals', 'Phosphorus (mg)', 'phosphorus', 1250],
  ['potassium', 'Potassium', 'mg', 'minerals', 'Potassium (mg)', 'potassium', 4700],
  ['selenium', 'Selenium', 'mcg', 'minerals', 'Selenium (mcg)', 'selenium', 55],
  ['sodium', 'Sodium', 'mg', 'minerals', 'Sodium (mg)', 'sodium', 2300],
  ['zinc', 'Zinc', 'mg', 'minerals', 'Zinc (mg)', 'zinc', 11],

  ['caffeine', 'Caffeine', 'mg', 'other', 'Caffeine (mg)', 'caffeine', 400],
  ['water', 'Water', 'g', 'other', 'Water (g)', null, null],
].map(([id, label, unit, group, csv, off, dv]) => ({ id, label, unit, group, csv, off, dv }));

export const NUTRIENT = Object.fromEntries(NUTRIENTS.map((n) => [n.id, n]));
export const BY_CSV = Object.fromEntries(NUTRIENTS.map((n) => [n.csv, n]));
export const MACROS = ['kcal', 'protein', 'fat', 'carbs'];
export const GROUPS = [
  ['macro', 'Macronutrients'], ['carbs', 'Carbohydrates'], ['fats', 'Fats'], ['protein', 'Amino Acids'],
  ['vitamins', 'Vitamins'], ['minerals', 'Minerals'], ['other', 'Other'],
];

export const COLORS = { kcal: 'var(--cal)', protein: 'var(--protein)', fat: 'var(--fat)', carbs: 'var(--carbs)' };
export const LETTER = { protein: 'P', fat: 'F', carbs: 'C' };

/** Multiply a nutrient map by a factor (drops null/NaN). */
export function scale(n, f) {
  const out = {};
  for (const k in n) { const v = n[k]; if (v != null && Number.isFinite(v)) out[k] = v * f; }
  return out;
}
/** Sum nutrient maps. */
export function addInto(acc, n) {
  for (const k in n) { const v = n[k]; if (v != null && Number.isFinite(v)) acc[k] = (acc[k] || 0) + v; }
  return acc;
}
/** Round for storage: macros to 0.1, the rest to 3 significant-ish decimals. */
export function tidy(n) {
  const out = {};
  for (const k in n) {
    const v = n[k];
    if (v == null || !Number.isFinite(v)) continue;
    out[k] = Math.round(v * 1000) / 1000;
  }
  return out;
}
export function kcalFromMacros(n) { return 4 * (n.protein || 0) + 4 * (n.carbs || 0) + 9 * (n.fat || 0) + 7 * (n.alcohol || 0); }
