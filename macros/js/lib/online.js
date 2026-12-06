// Online food databases (both open data, called directly from the browser):
//  - Open Food Facts (ODbL) — barcode lookup + text search, no key needed
//  - USDA FoodData Central (public domain) — branded-food search / barcode (GTIN) lookup; needs a free API key
//    (https://fdc.nal.usda.gov/api-key-signup). Used only when a key is saved in Settings.

import { NUTRIENTS } from './nutrients.js';
import { foodFromPer100g, foodFromServing } from './foodmodel.js';

const OFF = 'https://world.openfoodfacts.org';
const OFF_FIELDS = 'code,product_name,product_name_en,generic_name,brands,serving_size,serving_quantity,serving_quantity_unit,quantity,nutriments';
const FDC = 'https://api.nal.usda.gov/fdc/v1';

const UNIT_MULT = { g: 1, mg: 1000, mcg: 1e6, kcal: 1 };

async function getJson(url, timeoutMs = 12000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: ctl.signal, headers: { Accept: 'application/json' } });
    if (r.status === 404) return null;
    if (!r.ok) { const e = new Error(`HTTP ${r.status}`); e.status = r.status; throw e; }
    return await r.json();
  } finally { clearTimeout(t); }
}

/** "1 bag (32 g)" -> {count: 1, label: 'bag'} ; "2 cookies (30g)" -> {count: 2, label: 'cookies'} ; "30 g" -> {count: 30, label: 'g'} */
export function parseServingSize(text) {
  if (!text) return null;
  const s = String(text).replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
  const m = s.match(/^(\d+\s*\/\s*\d+|\d+(?:[.,]\d+)?)\s*(.*)$/);
  if (!m) return s ? { count: 1, label: s.toLowerCase() } : null;
  let count;
  if (m[1].includes('/')) { const [a, b] = m[1].split('/').map(Number); count = a / b; } else count = Number(m[1].replace(',', '.'));
  let label = m[2].trim().toLowerCase().replace(/^x\s+/, '');
  if (!label) label = 'serving';
  if (/^(g|gr|grams?|gramm?es?)$/.test(label)) label = 'g';
  if (/^(ml|millilit(er|re)s?)$/.test(label)) label = 'ml';
  if (/^(oz|ounces?)$/.test(label)) label = 'oz';
  return count > 0 ? { count, label } : null;
}

function offToFood(p) {
  if (!p) return null;
  const nm = p.nutriments || {};
  const name = (p.product_name || p.product_name_en || p.generic_name || '').trim();
  if (!name) return null;
  const brand = String(p.brands || '').split(',')[0].trim();
  const pick = (suffix) => {
    const out = {};
    for (const def of NUTRIENTS) {
      if (!def.off) continue;
      const v = nm[`${def.off}${suffix}`];
      if (typeof v !== 'number' || !Number.isFinite(v)) continue;
      out[def.id] = v * (UNIT_MULT[def.unit] || 1);
    }
    if (out.kcal == null) { const kj = nm[`energy${suffix}`]; if (typeof kj === 'number') out.kcal = kj / 4.184; }
    return out;
  };
  const per100 = pick('_100g');
  const perServing = pick('_serving');
  const sq = Number(p.serving_quantity) || null; // grams (or ml) in one label serving
  const parsed = parseServingSize(p.serving_size);
  const id = 'off:' + p.code;
  const base = { id, source: 'off', name, brand, barcode: p.code };

  if (per100.kcal != null || per100.protein != null) {
    const servings = [];
    let defQty;
    if (parsed && sq) {
      if (parsed.label === 'g') { defQty = sq; } else if (parsed.label === 'ml') { servings.push({ label: 'ml', grams: 1 }); defQty = sq; } else if (parsed.label === 'oz') { defQty = Math.round((sq / 28.3495) * 10) / 10; servings.push({ label: 'oz', grams: 28.3495 }); } else { servings.push({ label: parsed.label, grams: sq / parsed.count }); defQty = parsed.count; }
    } else if (sq) { servings.push({ label: 'serving', grams: sq }); defQty = 1; }
    return foodFromPer100g({ ...base, per100g: per100, servings, defQty });
  }
  if (perServing.kcal != null) {
    return foodFromServing({ ...base, perServing, label: parsed && !['g', 'ml', 'oz'].includes(parsed.label) ? parsed.label : 'serving', grams: sq || null });
  }
  return null;
}

function barcodeVariants(code) {
  const c = String(code).replace(/\D/g, '');
  const set = new Set([c]);
  if (c.length === 12) set.add('0' + c);
  if (c.length === 13 && c[0] === '0') set.add(c.slice(1));
  if (c.length === 8) set.add(c.padStart(13, '0'));
  return [...set];
}

export async function offByBarcode(code) {
  for (const c of barcodeVariants(code)) {
    const d = await getJson(`${OFF}/api/v2/product/${encodeURIComponent(c)}.json?fields=${OFF_FIELDS}`);
    if (d && d.status === 1 && d.product) {
      const f = offToFood({ ...d.product, code: d.product.code || c });
      if (f) return f;
    }
  }
  return null;
}

export async function offSearch(query, limit = 25) {
  const url = `${OFF}/cgi/search.pl?search_terms=${encodeURIComponent(query)}&json=1&page_size=${limit}&fields=${OFF_FIELDS}`;
  let d;
  try { d = await getJson(url, 20000); } catch (e) {
    // The service sheds anonymous search traffic when it is busy (HTTP 503/429). Wait once, then give up politely.
    if (e.status !== 503 && e.status !== 429) throw e;
    await new Promise((r) => setTimeout(r, 1500));
    try { d = await getJson(url, 20000); } catch (e2) { if (e2.status === 503 || e2.status === 429) e2.busy = true; throw e2; }
  }
  if (!d || !Array.isArray(d.products)) return [];
  const out = [];
  for (const p of d.products) { const f = offToFood(p); if (f && f.n.kcal != null) out.push(f); }
  return out;
}

// ----- USDA FoodData Central -----
// nutrient number -> app id (FDC values are per 100 g, already in the app's units for these)
const FDC_NUM = {
  208: 'kcal', 203: 'protein', 204: 'fat', 205: 'carbs', 291: 'fiber', 269: 'sugars', 539: 'sugarsAdded', 606: 'satFat', 645: 'monoFat',
  646: 'polyFat', 605: 'transFat', 601: 'cholesterol', 307: 'sodium', 306: 'potassium', 301: 'calcium', 303: 'iron', 304: 'magnesium',
  305: 'phosphorus', 309: 'zinc', 312: 'copper', 315: 'manganese', 317: 'selenium', 320: 'vitA', 401: 'vitC', 328: 'vitD', 323: 'vitE',
  430: 'vitK', 404: 'b1', 405: 'b2', 406: 'b3', 410: 'b5', 415: 'b6', 418: 'b12', 417: 'folate', 421: 'choline', 262: 'caffeine', 221: 'alcohol',
};
const titleCase = (s) => String(s || '').toLowerCase().replace(/(^|[\s(/-])([a-z])/g, (m, a, b) => a + b.toUpperCase());

function fdcToFood(f) {
  const per100 = {};
  for (const n of f.foodNutrients || []) {
    const numKey = Number(n.nutrientNumber ?? n.nutrient?.number);
    const id = FDC_NUM[numKey];
    const v = n.value ?? n.amount;
    if (id && typeof v === 'number' && per100[id] == null) per100[id] = v;
  }
  if (per100.kcal == null) return null;
  const servings = [];
  let defQty;
  const size = Number(f.servingSize) || null;
  const unit = String(f.servingSizeUnit || '').toLowerCase();
  if (size) {
    const hh = parseServingSize(f.householdServingFullText);
    if (hh && !['g', 'ml'].includes(hh.label)) { servings.push({ label: hh.label, grams: size / hh.count }); defQty = hh.count; } else if (unit.startsWith('ml') || unit === 'mlt') { servings.push({ label: 'ml', grams: 1 }); defQty = size; } else defQty = size;
  }
  const brand = titleCase(f.brandName || f.brandOwner || '');
  return foodFromPer100g({
    id: 'fdc:' + f.fdcId, source: 'fdc', name: f.dataType === 'Branded' ? titleCase(f.description) : f.description, brand,
    barcode: f.gtinUpc || undefined, per100g: per100, servings, defQty,
  });
}

export async function fdcSearch(query, key, limit = 25, dataTypes = 'Branded') {
  if (!key) return [];
  const url = `${FDC}/foods/search?query=${encodeURIComponent(query)}&pageSize=${limit}&dataType=${encodeURIComponent(dataTypes)}&api_key=${encodeURIComponent(key)}`;
  const d = await getJson(url, 15000);
  if (!d || !Array.isArray(d.foods)) return [];
  return d.foods.map(fdcToFood).filter(Boolean);
}

export async function fdcByBarcode(code, key) {
  if (!key) return null;
  for (const c of barcodeVariants(code)) {
    const list = await fdcSearch(c, key, 5);
    const norm = (x) => String(x || '').replace(/^0+/, '');
    const hit = list.find((f) => norm(f.barcode) === norm(c));
    if (hit) return hit;
  }
  return null;
}

/** Barcode -> food from the open databases (Open Food Facts first, then USDA if a key is configured). */
export async function lookupBarcode(code, { fdcKey } = {}) {
  let err = null;
  try { const f = await offByBarcode(code); if (f) return f; } catch (e) { err = e; }
  try { const f = await fdcByBarcode(code, fdcKey); if (f) return f; } catch (e) { err = err || e; }
  if (err) throw err;
  return null;
}

const searchCache = new Map(); // query -> results, for this session (saves repeat calls while typing back and forth)

/**
 * Text search across the online sources. Resolves to an array of foods; `warning` is set on it when one
 * source failed but another answered. Rejects (error.busy = rate limited) when nothing could be reached.
 */
export async function searchOnline(query, { fdcKey } = {}) {
  const ck = (fdcKey ? 'k:' : 'n:') + query.toLowerCase();
  if (searchCache.has(ck)) return searchCache.get(ck);
  const jobs = [offSearch(query)];
  if (fdcKey) jobs.push(fdcSearch(query, fdcKey));
  const res = await Promise.allSettled(jobs);
  if (res.every((r) => r.status === 'rejected')) throw res[0].reason;
  const off = res[0].status === 'fulfilled' ? res[0].value : [];
  const fdc = res[1] && res[1].status === 'fulfilled' ? res[1].value : [];
  const out = interleave(off, fdc);
  if (res[0].status === 'rejected') out.warning = 'Open Food Facts did not answer; showing USDA results only.';
  else if (res[1] && res[1].status === 'rejected') out.warning = res[1].reason && res[1].reason.status === 403 ? 'USDA rejected the API key saved in Settings; showing Open Food Facts results only.' : 'USDA did not answer; showing Open Food Facts results only.';
  else { if (searchCache.size > 60) searchCache.clear(); searchCache.set(ck, out); }
  return out;
}

function interleave(off, fdc) {
  // interleave, de-duplicating on barcode
  const seen = new Set(), out = [];
  const norm = (x) => String(x || '').replace(/^0+/, '');
  for (let i = 0; i < Math.max(off.length, fdc.length); i++) {
    for (const f of [fdc[i], off[i]]) {
      if (!f) continue;
      const k = f.barcode ? norm(f.barcode) : f.id;
      if (seen.has(k)) continue;
      seen.add(k); out.push(f);
    }
  }
  return out;
}
