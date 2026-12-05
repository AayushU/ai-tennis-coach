// Local food search over the personal library (history, custom foods, recipes, saved online foods)
// plus the bundled USDA common-foods database.

import { state, getVersion } from './store.js';
import { loadUsda, searchUsda } from './usda.js';
import { foodFromPer100g } from './foodmodel.js';

const stem = (t) => (t.length > 3 && t.endsWith('ies') ? t.slice(0, -3) + 'y' : t.length > 3 && t.endsWith('es') && !t.endsWith('ses') ? t.slice(0, -2) : t.length > 2 && t.endsWith('s') && !t.endsWith('ss') ? t.slice(0, -1) : t);
export const tokenize = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9%]+/g, ' ').trim().split(' ').filter(Boolean);

let index = null, indexVersion = -1;
function getIndex() {
  if (index && indexVersion === getVersion()) return index;
  index = [];
  for (const f of state.foods.values()) {
    const words = tokenize(f.name + ' ' + (f.brand || ''));
    index.push({ f, words, stems: words.map(stem) });
  }
  indexVersion = getVersion();
  return index;
}

const daysAgo = (stamp) => {
  if (!stamp) return 9999;
  const t = Date.parse(stamp.replace(' ', 'T'));
  return Number.isFinite(t) ? Math.max(0, (Date.now() - t) / 86400000) : 9999;
};

/** Usage score: frequency + recency. */
function usage(f) { return Math.log2(1 + (f.count || 0)) * 2 + Math.max(0, 6 - Math.log2(1 + daysAgo(f.lastUsed))); }

export function searchLibrary(query, limit = 40) {
  const q = tokenize(query).map(stem);
  const idx = getIndex();
  if (!q.length) return recentFoods(limit);
  const out = [];
  for (const it of idx) {
    let score = 0, ok = true;
    for (const t of q) {
      let best = -1;
      for (let i = 0; i < it.stems.length; i++) {
        const w = it.stems[i];
        let s = -1;
        if (w === t) s = 10; else if (w.startsWith(t)) s = 6; else if (t.length >= 3 && it.words[i].includes(t)) s = 2;
        if (s > 0) s += Math.max(0, 3 - i * 0.5);
        if (s > best) best = s;
      }
      if (best < 0) { ok = false; break; }
      score += best;
    }
    if (!ok) continue;
    score += usage(it.f) - it.words.length * 0.15;
    out.push({ f: it.f, score });
  }
  out.sort((a, b) => b.score - a.score);
  return out.slice(0, limit).map((x) => x.f);
}

export function recentFoods(limit = 40) {
  return [...state.foods.values()].filter((f) => f.lastUsed).sort((a, b) => (a.lastUsed < b.lastUsed ? 1 : -1)).slice(0, limit);
}
export function frequentFoods(limit = 40) {
  return [...state.foods.values()].filter((f) => f.count).sort((a, b) => (b.count || 0) - (a.count || 0)).slice(0, limit);
}

let usdaReady = false, usdaLoading = null;
export function ensureUsda() {
  if (usdaReady) return Promise.resolve(true);
  if (!usdaLoading) usdaLoading = loadUsda().then(() => { usdaReady = true; return true; }).catch(() => { usdaLoading = null; return false; });
  return usdaLoading;
}
/** Bundled USDA foods (sync once loaded; returns [] before that). */
export function searchCommon(query, limit = 25) {
  if (!usdaReady || !tokenize(query).length) return [];
  return searchUsda(query, limit).map(normalizeUsda);
}
function normalizeUsda(u) {
  if (u.n && u.servings && u.servings[0] && u.servings[0].mult != null) return u;
  return foodFromPer100g({ id: u.id, source: 'usda', name: u.name, brand: '', per100g: u.per100g, servings: (u.servings || []).filter((s) => s.label !== 'g' && s.label !== 'oz'), def: 0 });
}

/** Names from the imported history that have no nutrition data (used as search suggestions). */
export function searchSuggestions(query, limit = 8) {
  const q = tokenize(query).map(stem);
  if (!q.length) return [];
  const have = new Set([...state.foods.values()].map((f) => f.name.toLowerCase()));
  const out = [];
  for (const name of state.suggestions) {
    if (have.has(name.toLowerCase())) continue;
    const words = tokenize(name).map(stem);
    if (q.every((t) => words.some((w) => w.startsWith(t)))) { out.push(name); if (out.length >= limit) break; }
  }
  return out;
}
