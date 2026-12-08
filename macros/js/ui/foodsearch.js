// Food search, barcode scanner, food detail / entry editor, quick add and custom food editor.

import { html, Icon, useStore, useState, useEffect, useLayoutEffect, useRef, useMemo, openSheet, closeAllSheets, toast, r0, cls, confirmDialog, nav } from './h.js';
import { state, addEntries, updateEntry, deleteEntry, saveFood, deleteFood, touchFood, foodByBarcode, totalsOn, targetsOn } from '../lib/store.js';
import { today, nowTime, parse, fmtWeekdayMonthDay, fmtHour } from '../lib/dates.js';
import { NUTRIENTS, NUTRIENT, GROUPS, scale, tidy, kcalFromMacros } from '../lib/nutrients.js';
import { foodIcon, makeEntry, nutrientsFor, displayName, fmtQty, servingText, uid, hashStr, nameKey, foodFromServing, OZ } from '../lib/foodmodel.js';
import { searchLibrary, searchCommon, ensureUsda, recentFoods, frequentFoods, searchSuggestions } from '../lib/search.js';
import { searchOnline, lookupBarcode } from '../lib/online.js';
import { startScanner, decodeImage, validBarcode } from '../lib/barcode.js';
import { LogWeight } from './dialogs.js';

const Flame = ({ size = 12 }) => html`<${Icon} name="local_fire_department" fill size=${size} style="display:inline-block;vertical-align:-2px" />`;
const SOURCE_TAG = { usda: 'USDA', off: 'Open Food Facts', fdc: 'USDA Branded', custom: 'Custom', recipe: 'Recipe' };

// Phones only raise the keyboard for a focus() made during the tap itself, and the search field does not exist
// yet at that moment. So the tap focuses a stand-in field straight away; the real one takes the focus over as
// soon as it is on screen, and the keyboard stays up throughout.
let primer = null;
function dropPrimer() { if (primer) { primer.remove(); primer = null; } }
function primeKeyboard() {
  dropPrimer();
  const el = document.createElement('input');
  el.type = 'search'; el.tabIndex = -1;
  for (const [k, v] of [['aria-hidden', 'true'], ['enterkeyhint', 'search'], ['autocomplete', 'off'], ['autocorrect', 'off'], ['spellcheck', 'false']]) el.setAttribute(k, v);
  el.style.cssText = 'position:fixed;top:38%;left:0;width:1px;height:1px;opacity:0;border:0;padding:0;font-size:16px;pointer-events:none';
  document.body.appendChild(el);
  try { el.focus({ preventScroll: true }); } catch { el.focus(); }
  primer = el;
  setTimeout(() => { if (primer === el) dropPrimer(); }, 2000);
}

export function openSearch(ctx = {}) { primeKeyboard(); openSheet(Search, { ctx: { date: today(), ...ctx } }, { full: true }); }

/**
 * Keep a full-screen sheet inside the part of the screen the keyboard leaves free, so whatever sits at its
 * bottom edge (the search field) rests on top of the keyboard instead of underneath it.
 */
function useFitAboveKeyboard(ref) {
  useLayoutEffect(() => {
    const sheet = ref.current && ref.current.closest('.sheet');
    const vv = window.visualViewport;
    if (!sheet || !vv) return undefined;
    const fit = () => {
      sheet.style.setProperty('--vvh', `${Math.round(vv.height)}px`);
      sheet.style.setProperty('--vvt', `${Math.max(0, Math.round(vv.offsetTop))}px`);
      sheet.classList.toggle('kb-open', document.documentElement.clientHeight - vv.height > 120);
    };
    sheet.classList.add('fit-vv');
    fit();
    vv.addEventListener('resize', fit); vv.addEventListener('scroll', fit);
    return () => { vv.removeEventListener('resize', fit); vv.removeEventListener('scroll', fit); };
  }, []);
}
export function openScanner(ctx = {}) { openSheet(Scanner, { ctx: { date: today(), ...ctx } }, { full: true }); }

function logFood(food, idx, qty, ctx) {
  const time = ctx.time || nowTime();
  const e = makeEntry(food, idx, qty, ctx.date, time);
  addEntries([e]);
  touchFood(food, idx, qty, `${ctx.date} ${time}`);
  toast(`Logged ${displayName(food)}`);
  return e;
}

export function macroLine(n) {
  return html`${r0(n.kcal || 0)}<${Flame} /> ${r0(n.protein || 0)}P ${r0(n.fat || 0)}F ${r0(n.carbs || 0)}C`;
}

function FoodRow({ food, ctx, onDone }) {
  const idx = Math.min(food.def || 0, food.servings.length - 1);
  const qty = food.defQty || 1;
  const n = nutrientsFor(food, idx, qty);
  const open = () => openSheet(FoodDetail, { food, ctx, onDone });
  return html`<div class="food">
    <button class="emoji" onClick=${open} tabindex="-1">${foodIcon(food.name)}</button>
    <button style="text-align:left;min-width:0" onClick=${open}>
      <div class="nm">${displayName(food)}${SOURCE_TAG[food.source] && food.source !== 'recipe' && food.source !== 'custom' ? html`<span class="tag">${SOURCE_TAG[food.source]}</span>` : ''}</div>
      <div class="mc">${macroLine(n)} · ${servingText(qty, food.servings[idx].label)}</div>
    </button>
    <button class="add" aria-label=${'Quick log ' + food.name} onClick=${() => { logFood(food, idx, qty, ctx); onDone && onDone(); }}><${Icon} name="add" size=${20} /></button>
  </div>`;
}

const TABS = [['all', 'All'], ['recent', 'History'], ['frequent', 'Frequent'], ['custom', 'Custom & Recipes'], ['common', 'Common Foods'], ['online', 'Online']];

function Search({ close, ctx }) {
  useStore();
  const [q, setQ] = useState(ctx.query || '');
  const [tab, setTab] = useState('all');
  const [usda, setUsda] = useState(false);
  const [online, setOnline] = useState({ q: '', list: [], loading: false, error: null });
  const inputRef = useRef(null);
  const seq = useRef(0);
  useFitAboveKeyboard(inputRef);
  // Take the focus (and with it the keyboard) as soon as the field exists.
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (el) { try { el.focus({ preventScroll: true }); } catch { el.focus(); } }
    dropPrimer();
    return dropPrimer;
  }, []);
  useEffect(() => { ensureUsda().then(setUsda); }, []);
  // Dragging the list puts the keyboard away, so the results get the whole screen and the field drops to the foot.
  // A small threshold keeps an unsteady tap on a row from counting as a drag.
  const dragY = useRef(null);
  const onListTouchStart = (e) => { dragY.current = e.touches[0] ? e.touches[0].clientY : null; };
  const onListTouchMove = (e) => {
    if (dragY.current == null || !e.touches[0] || Math.abs(e.touches[0].clientY - dragY.current) < 10) return;
    dragY.current = null;
    if (document.activeElement === inputRef.current) inputRef.current.blur();
  };
  const hour = Number(String(ctx.time || nowTime()).slice(0, 2)) || 0;
  const eaten = r0(totalsOn(ctx.date).n.kcal || 0);
  const goal = targetsOn(ctx.date);

  const query = q.trim();
  const runOnline = (text) => {
    const id = ++seq.current;
    setOnline({ q: text, list: [], loading: true, error: null });
    searchOnline(text, { fdcKey: state.settings.fdcKey })
      .then((list) => { if (id === seq.current) setOnline({ q: text, list, loading: false, error: null }); })
      .catch((e) => { if (id === seq.current) setOnline({ q: text, list: [], loading: false, error: navigator.onLine === false ? 'You are offline. Your foods and the built-in USDA foods still work.' : e && e.busy ? 'Open Food Facts is limiting searches right now. Barcode lookups and the built-in USDA foods still work.' : 'Online search could not be reached.' }); });
  };
  useEffect(() => {
    if (!state.settings.onlineSearch || query.length < 3 || (tab !== 'all' && tab !== 'online')) return;
    const t = setTimeout(() => runOnline(query), 650);
    return () => clearTimeout(t);
  }, [query, tab]);

  const lib = useMemo(() => {
    if (tab === 'frequent' && !query) return frequentFoods(60);
    let list = query ? searchLibrary(query, 60) : recentFoods(60);
    if (tab === 'custom') list = (query ? list : [...state.foods.values()]).filter((f) => f.source === 'custom' || f.source === 'recipe' || f.custom);
    return list;
  }, [query, tab, state.foods.size]);
  const common = useMemo(() => (usda && query ? searchCommon(query, tab === 'common' ? 60 : 12) : []), [query, usda, tab]);
  const sugg = useMemo(() => (query.length >= 3 ? searchSuggestions(query, 5) : []), [query]);
  const showLib = tab !== 'common' && tab !== 'online';
  const showCommon = tab === 'all' || tab === 'common';
  const showOnline = (tab === 'all' || tab === 'online') && query.length >= 3;
  const done = () => closeAllSheets();

  return html`
    <div class="search-top">
      <div class="search-head">
        <button class="chipbtn round" onClick=${close} aria-label="Close"><${Icon} name="close" size=${20} /></button>
        <span class="chipbtn">${fmtHour(hour)}</span>
        <span class="chipbtn kcal">${eaten.toLocaleString()}${goal && goal.calories ? ` / ${r0(goal.calories).toLocaleString()}` : ' kcal'}</span>
        <span class="grow"></span>
        <button class="chipbtn round" onClick=${() => { close(); openScanner(ctx); }} aria-label="Scan a barcode"><${Icon} name="barcode_scanner" size=${22} /></button>
      </div>
      <div class="search-tabs">${TABS.map(([id, label]) => html`<button class=${cls(tab === id && 'on')} onClick=${() => setTab(id)}>${label}</button>`)}</div>
    </div>
    <div class="search-body" onTouchStart=${onListTouchStart} onTouchMove=${onListTouchMove}>
      ${ctx.date !== today() && html`<div class="hint">Logging to ${fmtWeekdayMonthDay(ctx.date)}</div>`}
      ${showLib && html`
        <div class="grp"><span>${query ? 'Your foods' : tab === 'frequent' ? 'Most logged' : tab === 'custom' ? 'Custom foods & recipes' : 'Recent'}</span><span>${lib.length || ''}</span></div>
        ${lib.map((f) => html`<${FoodRow} key=${f.id} food=${f} ctx=${ctx} onDone=${done} />`)}
        ${!lib.length && html`<div class="hint">${query ? 'No matches in your foods.' : state.foods.size ? 'Nothing here yet.' : 'Foods you log will appear here. Import your history from More → Import data.'}</div>`}`}
      ${showCommon && query && html`
        <div class="grp"><span>Common foods (USDA)</span><span>${common.length || ''}</span></div>
        ${common.map((f) => html`<${FoodRow} key=${f.id} food=${f} ctx=${ctx} onDone=${done} />`)}
        ${!common.length && html`<div class="hint">${usda ? 'No matches.' : 'Loading food database…'}</div>`}`}
      ${tab === 'common' && !query && html`<div class="hint" style="margin-top:16px">Type to search 13,000+ foods and prepared dishes from the USDA food databases. Works offline.</div>`}
      ${showOnline && html`
        <div class="grp"><span>Online (branded products)</span><span>${online.loading ? html`<i class="spinner"></i>` : online.q === query ? online.list.length || '' : ''}</span></div>
        ${online.q === query && online.list.map((f) => html`<${FoodRow} key=${f.id} food=${f} ctx=${ctx} onDone=${done} />`)}
        ${online.error && html`<div class="hint">${online.error} <button class="link" onClick=${() => runOnline(query)}>Try again</button></div>`}
        ${online.list.warning && online.q === query && html`<div class="hint">${online.list.warning}</div>`}
        ${!online.loading && online.q === query && !online.list.length && !online.error && html`<div class="hint">No online results.</div>`}
        ${!state.settings.onlineSearch && html`<div class="hint">Online search is off (Settings).</div>`}`}
      ${tab === 'online' && query.length < 3 && html`<div class="hint" style="margin-top:16px">Type at least 3 letters to search Open Food Facts${state.settings.fdcKey ? ' and USDA branded foods' : ''}.</div>`}
      ${sugg.length > 0 && (tab === 'all' || tab === 'recent') && html`
        <div class="grp"><span>From your old history (no nutrition saved)</span></div>
        ${sugg.map((name) => html`<button class="food" onClick=${() => { setQ(name.replace(/ By .*/, '')); setTab('online'); }}><span class="emoji">${foodIcon(name)}</span><span class="nm">${name}</span><span class="add"><${Icon} name="search" size=${18} /></span></button>`)}`}
      <div class="grp"><span>More ways to add</span></div>
      <div class="menu">
        <button onClick=${() => openSheet(QuickAdd, { ctx, onDone: done })}><span class="mi"><${Icon} name="bolt" size=${20} /></span><span>Quick add<small>Enter calories and macros directly</small></span></button>
        <button onClick=${() => openSheet(FoodEditor, { initial: query ? { name: query } : null, ctx })}><span class="mi"><${Icon} name="edit" size=${20} /></span><span>Create a custom food<small>Save a food with its own nutrition label</small></span></button>
      </div>
    </div>
    <div class="search-bar">
      <div class="search-input">
        <div class="box">
          <${Icon} name="search" size=${20} />
          <input ref=${inputRef} type="search" enterkeyhint="search" autocomplete="off" autocorrect="off" spellcheck="false" placeholder="Search for a food" value=${q}
            onInput=${(e) => setQ(e.target.value)} onKeyDown=${(e) => { if (e.key === 'Enter' && query.length >= 2) { runOnline(query); e.target.blur(); } }} />
          ${q && html`<button onClick=${() => { setQ(''); inputRef.current.focus(); }} aria-label="Clear"><${Icon} name="close" size=${18} /></button>`}
        </div>
      </div>
    </div>`;
}

// ---------- food detail (log a food) / entry editor ----------
function NutrientList({ n }) {
  return html`<div class="nutlist">
    ${GROUPS.map(([gid, glabel]) => {
      const rows = NUTRIENTS.filter((d) => d.group === gid && n[d.id] != null && !(gid === 'macro' && d.id !== 'alcohol'));
      if (!rows.length) return null;
      return html`<div><div class="g">${glabel}</div>${rows.map((d) => html`<div class="r"><span>${d.label}</span><span>${fmtNut(n[d.id])} ${d.unit}</span></div>`)}</div>`;
    })}
  </div>`;
}
export const fmtNut = (v) => (v == null ? '–' : v >= 100 ? String(Math.round(v)) : v >= 10 ? String(Math.round(v * 10) / 10) : String(Math.round(v * 100) / 100));

function MacroTiles({ n }) {
  return html`<div class="fd-macros">
    <div><b>${r0(n.kcal || 0)}</b><span>kcal</span></div>
    <div><b style="color:var(--protein)">${fmtNut(n.protein || 0)}</b><span>Protein</span></div>
    <div><b style="color:var(--fat)">${fmtNut(n.fat || 0)}</b><span>Fat</span></div>
    <div><b style="color:var(--carbs)">${fmtNut(n.carbs || 0)}</b><span>Carbs</span></div>
  </div>`;
}

function QtyRow({ qty, setQty, idx, setIdx, servings, time, setTime }) {
  return html`<div class="row3" style="grid-template-columns:0.8fr 1.4fr 1fr">
    <label class="field"><span>Amount</span><input type="text" inputmode="decimal" value=${qty} onInput=${(e) => setQty(e.target.value)} onFocus=${(e) => e.target.select()} /></label>
    <label class="field"><span>Serving</span><select value=${idx} onChange=${(e) => setIdx(Number(e.target.value))}>
      ${servings.map((s, i) => html`<option value=${i}>${s.label}${s.grams && s.label !== 'g' ? ` (${Math.round(s.grams * 10) / 10} g)` : ''}</option>`)}
    </select></label>
    <label class="field"><span>Time</span><input type="time" value=${time} onInput=${(e) => setTime(e.target.value)} /></label>
  </div>`;
}
const parseQty = (s) => { const v = Number(String(s).replace(',', '.')); return Number.isFinite(v) && v > 0 ? v : 0; };

export function FoodDetail({ close, food, ctx, onDone }) {
  const [idx, setIdx] = useState(Math.min(food.def || 0, food.servings.length - 1));
  const [qty, setQty] = useState(String(food.defQty || 1));
  const [time, setTime] = useState(ctx.time || nowTime());
  const [more, setMore] = useState(false);
  const q = parseQty(qty);
  const n = nutrientsFor(food, idx, q);
  const inLib = state.foods.has(food.id);
  const changeServing = (i) => {
    // keep the amount sensible when switching between e.g. "bag" and "g"
    const from = food.servings[idx], to = food.servings[i];
    if (from && to && q > 0) { const v = (q * from.mult) / to.mult; setQty(String(Math.round(v * 100) / 100)); }
    setIdx(i);
  };
  return html`<div>
    <div class="sheet-head"><div><div class="fd-name">${foodIcon(food.name)} ${food.name}</div>
      <div class="fd-brand">${[food.brand, SOURCE_TAG[food.source], food.barcode && `Barcode ${food.barcode}`].filter(Boolean).join(' · ')}</div></div>
      <button class="iconbtn" onClick=${close} aria-label="Close"><${Icon} name="close" size=${20} /></button></div>
    <${MacroTiles} n=${n} />
    <${QtyRow} qty=${qty} setQty=${setQty} idx=${idx} setIdx=${changeServing} servings=${food.servings} time=${time} setTime=${setTime} />
    <button class="btn primary block-btn" disabled=${!q} onClick=${() => { logFood(food, idx, q, { ...ctx, time }); close(); onDone && onDone(); }}>Log to ${ctx.date === today() ? 'today' : fmtWeekdayMonthDay(ctx.date)}</button>
    <div class="pills" style="border:0;margin-top:4px">
      <button class="pillbtn" onClick=${() => setMore(!more)}><${Icon} name="info" size=${17} />${more ? 'Hide' : 'All'} nutrients</button>
      <button class="pillbtn" onClick=${() => openSheet(FoodEditor, { initial: food, ctx, copy: !inLib || food.source !== 'custom' })}><${Icon} name="edit" size=${17} />${inLib && food.source === 'custom' ? 'Edit food' : 'Edit as custom'}</button>
      ${inLib && html`<button class="pillbtn" onClick=${async () => { if (await confirmDialog({ title: 'Remove from your foods?', message: 'Past log entries are kept.', ok: 'Remove', danger: true })) { deleteFood(food.id); close(); } }}><${Icon} name="delete" size=${17} />Remove</button>`}
    </div>
    ${more && html`<${NutrientList} n=${n} />`}
  </div>`;
}

export function EntryEditor({ close, entryId }) {
  useStore();
  const entry = state.entries.get(entryId);
  if (!entry) { close(); return null; }
  const food = entry.foodId ? state.foods.get(entry.foodId) : null;
  // Prefer live serving maths from the library food; otherwise scale the logged totals.
  const servings = food ? food.servings : [{ label: entry.unit, mult: 1 }];
  const startIdx = food ? Math.max(0, food.servings.findIndex((s) => s.label === entry.unit)) : 0;
  const unitKnown = !food || food.servings.some((s) => s.label === entry.unit);
  const [idx, setIdx] = useState(startIdx);
  const [qty, setQty] = useState(String(entry.qty));
  const [time, setTime] = useState(entry.time);
  const [more, setMore] = useState(false);
  const q = parseQty(qty);
  const useFood = food && unitKnown;
  const perUnit = entry.qty > 0 ? scale(entry.n, 1 / entry.qty) : entry.n;
  let n;
  if (useFood && idx !== startIdx) n = nutrientsFor(food, idx, q);
  else n = tidy(scale(perUnit, q)); // same unit: scale what was logged (keeps imported history exact)
  const srv = useFood ? servings : [{ label: entry.unit, mult: 1 }];
  const save = () => {
    const s = srv[useFood ? idx : 0];
    updateEntry({ ...entry, edited: true, qty: q, unit: s.label, time, n, ...(s.grams ? { grams: Math.round(s.grams * q * 10) / 10 } : entry.grams && entry.qty ? { grams: Math.round((entry.grams / entry.qty) * q * 10) / 10 } : {}) });
    close();
  };
  return html`<div>
    <div class="sheet-head"><div><div class="fd-name">${foodIcon(entry.name)} ${entry.name}</div><div class="fd-brand">${fmtWeekdayMonthDay(entry.date)}</div></div>
      <button class="iconbtn" onClick=${close} aria-label="Close"><${Icon} name="close" size=${20} /></button></div>
    <${MacroTiles} n=${n} />
    <${QtyRow} qty=${qty} setQty=${setQty} idx=${useFood ? idx : 0} setIdx=${(i) => { const from = srv[idx], to = srv[i]; if (q > 0 && from && to) setQty(String(Math.round(((q * from.mult) / to.mult) * 100) / 100)); setIdx(i); }} servings=${srv} time=${time} setTime=${setTime} />
    <div class="row2" style="margin-top:14px">
      <button class="btn danger" onClick=${() => { deleteEntry(entry.id); toast('Entry deleted'); close(); }}>Delete</button>
      <button class="btn primary" disabled=${!q} onClick=${save}>Save</button>
    </div>
    <div class="pills" style="border:0;margin-top:4px">
      <button class="pillbtn" onClick=${() => setMore(!more)}><${Icon} name="info" size=${17} />${more ? 'Hide' : 'All'} nutrients</button>
      <button class="pillbtn" onClick=${() => { addEntries([{ ...entry, id: uid('e'), ord: Date.now(), src: 'app' }]); toast('Duplicated'); close(); }}><${Icon} name="content_copy" size=${17} />Duplicate</button>
      <button class="pillbtn" onClick=${() => { addEntries([{ ...entry, id: uid('e'), ord: Date.now(), date: today(), time: nowTime(), src: 'app' }]); toast('Copied to today'); close(); }}><${Icon} name="event" size=${17} />Copy to today</button>
    </div>
    ${more && html`<${NutrientList} n=${n} />`}
  </div>`;
}

// ---------- quick add ----------
export function QuickAdd({ close, ctx, onDone }) {
  const [f, setF] = useState({ name: '', kcal: '', protein: '', fat: '', carbs: '' });
  const [time, setTime] = useState(ctx.time || nowTime());
  const num = (k) => { const v = Number(String(f[k]).replace(',', '.')); return Number.isFinite(v) && v >= 0 ? v : 0; };
  const macroK = kcalFromMacros({ protein: num('protein'), fat: num('fat'), carbs: num('carbs') });
  const kcal = f.kcal === '' ? macroK : num('kcal');
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const ok = kcal > 0 || macroK > 0;
  return html`<div>
    <div class="sheet-head"><h2>Quick add</h2><button class="iconbtn" onClick=${close} aria-label="Close"><${Icon} name="close" size=${20} /></button></div>
    <label class="field"><span>Name (optional)</span><input type="text" placeholder="Quick Add" value=${f.name} onInput=${set('name')} /></label>
    <div class="row4">
      <label class="field"><span>Calories</span><input type="text" inputmode="decimal" placeholder=${macroK ? String(Math.round(macroK)) : '0'} value=${f.kcal} onInput=${set('kcal')} /></label>
      <label class="field"><span>Protein g</span><input type="text" inputmode="decimal" value=${f.protein} onInput=${set('protein')} /></label>
      <label class="field"><span>Fat g</span><input type="text" inputmode="decimal" value=${f.fat} onInput=${set('fat')} /></label>
      <label class="field"><span>Carbs g</span><input type="text" inputmode="decimal" value=${f.carbs} onInput=${set('carbs')} /></label>
    </div>
    <label class="field"><span>Time</span><input type="time" value=${time} onInput=${(e) => setTime(e.target.value)} /></label>
    <div class="hint">Leave calories empty to calculate them from the macros.</div>
    <button class="btn primary block-btn" disabled=${!ok} onClick=${() => {
      addEntries([{ id: uid('e'), ord: Date.now(), date: ctx.date, time, name: f.name.trim() || 'Quick Add', unit: 'serving', qty: 1, n: tidy({ kcal, protein: num('protein'), fat: num('fat'), carbs: num('carbs') }), src: 'app' }]);
      toast('Logged'); close(); onDone && onDone();
    }}>Log ${r0(kcal)} kcal</button>
  </div>`;
}

// ---------- custom food editor ----------
const EXTRA_FIELDS = ['fiber', 'sugars', 'sugarsAdded', 'satFat', 'transFat', 'cholesterol', 'sodium', 'potassium', 'calcium', 'iron', 'vitD', 'caffeine', 'alcohol'];
export function FoodEditor({ close, initial, ctx, copy = false, barcode }) {
  const base = initial && initial.servings ? initial : null;
  const s0 = base ? base.servings[Math.min(base.def || 0, base.servings.length - 1)] : null;
  const n0 = base ? scale(base.n, s0.mult) : {};
  const editing = base && !copy && base.source === 'custom';
  const [f, setF] = useState(() => ({
    name: (initial && initial.name) || '', brand: (base && base.brand) || '', barcode: barcode || (base && base.barcode) || '',
    label: s0 ? s0.label : 'serving', grams: s0 && s0.grams ? String(Math.round(s0.grams * 10) / 10) : '',
    ...Object.fromEntries(['kcal', 'protein', 'fat', 'carbs', ...EXTRA_FIELDS].map((k) => [k, n0[k] != null ? String(Math.round(n0[k] * 100) / 100) : ''])),
  }));
  const [more, setMore] = useState(false);
  const [err, setErr] = useState('');
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const num = (k) => { if (f[k] === '' || f[k] == null) return null; const v = Number(String(f[k]).replace(',', '.')); return Number.isFinite(v) && v >= 0 ? v : null; };
  const save = (thenLog) => {
    const name = f.name.trim();
    if (!name) { setErr('Give the food a name.'); return; }
    const per = {};
    // keep nutrients we do not show a field for (e.g. from an online food being customised)
    for (const k in n0) per[k] = n0[k];
    for (const k of ['kcal', 'protein', 'fat', 'carbs', ...EXTRA_FIELDS]) { const v = num(k); if (v != null) per[k] = v; else delete per[k]; }
    if (per.kcal == null) per.kcal = kcalFromMacros(per);
    if (!(per.kcal > 0) && !(per.protein > 0)) { setErr('Enter calories or macros for one serving.'); return; }
    const grams = num('grams');
    const food = foodFromServing({
      id: editing ? base.id : 'c:' + hashStr(nameKey(name) + Date.now()), source: 'custom', name, brand: f.brand.trim(),
      barcode: f.barcode.trim() || undefined, perServing: per, label: f.label.trim() || 'serving', grams: grams || null,
    });
    if (editing) { food.count = base.count; food.lastUsed = base.lastUsed; }
    food.custom = true; food.edited = true;
    saveFood(food);
    toast(editing ? 'Food updated' : 'Custom food saved');
    closeAllSheets();
    if (thenLog && ctx) openSheet(FoodDetail, { food, ctx });
  };
  return html`<div>
    <div class="sheet-head"><h2>${editing ? 'Edit food' : 'New custom food'}</h2><button class="iconbtn" onClick=${close} aria-label="Close"><${Icon} name="close" size=${20} /></button></div>
    <label class="field"><span>Name</span><input type="text" value=${f.name} onInput=${set('name')} /></label>
    <div class="row2">
      <label class="field"><span>Brand (optional)</span><input type="text" value=${f.brand} onInput=${set('brand')} /></label>
      <label class="field"><span>Barcode (optional)</span><input type="text" inputmode="numeric" value=${f.barcode} onInput=${set('barcode')} /></label>
    </div>
    <div class="row2">
      <label class="field"><span>Serving name</span><input type="text" placeholder="serving, bar, cup…" value=${f.label} onInput=${set('label')} /></label>
      <label class="field"><span>Serving weight (g, optional)</span><input type="text" inputmode="decimal" value=${f.grams} onInput=${set('grams')} /></label>
    </div>
    <div class="grp"><span>Nutrition per 1 ${f.label || 'serving'}</span></div>
    <div class="row4">
      <label class="field" style="margin-top:4px"><span>Calories</span><input type="text" inputmode="decimal" value=${f.kcal} onInput=${set('kcal')} /></label>
      <label class="field" style="margin-top:4px"><span>Protein g</span><input type="text" inputmode="decimal" value=${f.protein} onInput=${set('protein')} /></label>
      <label class="field" style="margin-top:4px"><span>Fat g</span><input type="text" inputmode="decimal" value=${f.fat} onInput=${set('fat')} /></label>
      <label class="field" style="margin-top:4px"><span>Carbs g</span><input type="text" inputmode="decimal" value=${f.carbs} onInput=${set('carbs')} /></label>
    </div>
    <button class="pillbtn" style="margin-top:12px" onClick=${() => setMore(!more)}><${Icon} name=${more ? 'remove' : 'add'} size=${17} />More nutrients</button>
    ${more && html`<div class="row3">${EXTRA_FIELDS.map((k) => html`<label class="field"><span>${NUTRIENT[k].label} ${NUTRIENT[k].unit}</span><input type="text" inputmode="decimal" value=${f[k]} onInput=${set(k)} /></label>`)}</div>`}
    ${err && html`<div class="err">${err}</div>`}
    <div class="row2" style="margin-top:16px">
      <button class="btn" onClick=${() => save(false)}>Save</button>
      <button class="btn primary" onClick=${() => save(true)}>Save & log</button>
    </div>
  </div>`;
}

// ---------- barcode scanner ----------
function Scanner({ close, ctx }) {
  const videoRef = useRef(null);
  const ctl = useRef(null);
  const busy = useRef(false);
  const [status, setStatus] = useState({ kind: 'starting', msg: 'Starting camera…' });
  const [torch, setTorch] = useState(false);
  const [hasTorch, setHasTorch] = useState(false);
  const [manual, setManual] = useState('');
  const [showManual, setShowManual] = useState(false);

  const handle = async (code) => {
    if (busy.current) return;
    busy.current = true;
    if (navigator.vibrate) navigator.vibrate(40);
    setStatus({ kind: 'lookup', msg: `Looking up ${code}…`, code });
    try {
      let food = foodByBarcode(code);
      if (!food) food = await lookupBarcode(code, { fdcKey: state.settings.fdcKey });
      if (food) {
        if (ctl.current) ctl.current.stop();
        close();
        if (!state.foods.has(food.id)) saveFood(food, { silent: true }); // remember scanned products for offline use
        openSheet(FoodDetail, { food, ctx, onDone: closeAllSheets });
        return;
      }
      setStatus({ kind: 'notfound', msg: `No product found for ${code}.`, code });
    } catch (e) {
      setStatus({ kind: 'error', msg: navigator.onLine === false ? `You are offline, so ${code} could not be looked up.` : `Lookup failed for ${code}. Check your connection.`, code });
    }
    setTimeout(() => { busy.current = false; }, 1500);
  };

  useEffect(() => {
    let dead = false;
    startScanner(videoRef.current, handle).then((c) => {
      if (dead) { c.stop(); return; }
      ctl.current = c; setHasTorch(c.hasTorch);
      setStatus({ kind: 'scanning', msg: 'Point the camera at a barcode' });
    }).catch((e) => {
      const denied = e && (e.name === 'NotAllowedError' || e.name === 'SecurityError');
      setStatus({ kind: 'nocam', msg: denied ? 'Camera permission was denied. Allow camera access for this site in your browser settings, or use a photo / type the number.' : `Camera unavailable (${(e && e.message) || e}). Use a photo or type the number.` });
      setShowManual(true);
    });
    return () => { dead = true; if (ctl.current) ctl.current.stop(); };
  }, []);

  const onPhoto = async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    setStatus({ kind: 'lookup', msg: 'Reading photo…' });
    try { const code = await decodeImage(file); if (code) handle(code); else setStatus({ kind: 'error', msg: 'No barcode found in that photo. Try again closer and in focus.' }); } catch { setStatus({ kind: 'error', msg: 'Could not read that photo.' }); }
    e.target.value = '';
  };
  const submitManual = () => { const c = manual.replace(/\D/g, ''); if (c.length >= 6) { busy.current = false; handle(c); } };

  return html`<div class="scanner">
    <video ref=${videoRef} playsinline muted autoplay></video>
    <div class="scan-ui">
      <div class="scan-top">
        <button onClick=${close} aria-label="Close scanner"><${Icon} name="close" size=${24} /></button>
        ${hasTorch && html`<button onClick=${() => { const v = !torch; setTorch(v); ctl.current && ctl.current.setTorch(v); }} aria-label="Toggle flashlight"><${Icon} name=${torch ? 'flash_on' : 'flash_off'} size=${22} /></button>`}
      </div>
      <div class="scan-frame"></div>
      <div class="scan-msg">
        <div>${status.kind === 'lookup' && html`<i class="spinner"></i> `}${status.msg}</div>
        ${(status.kind === 'notfound') && html`<button class="btn" onClick=${() => { if (ctl.current) ctl.current.stop(); close(); openSheet(FoodEditor, { ctx, barcode: status.code }); }}>Create a food for this barcode</button>`}
        ${showManual && html`<div style="display:flex;gap:8px;width:100%;max-width:330px">
          <input class="input" style="flex:1;background:rgba(0,0,0,.6)" inputmode="numeric" placeholder="Barcode number" value=${manual} onInput=${(e) => setManual(e.target.value)} onKeyDown=${(e) => e.key === 'Enter' && submitManual()} />
          <button class="btn primary" disabled=${!validBarcode(manual.replace(/\D/g, ''))} onClick=${submitManual}>Find</button></div>`}
        <div style="display:flex;gap:10px;flex-wrap:wrap;justify-content:center">
          ${!showManual && html`<button class="btn" onClick=${() => setShowManual(true)}><${Icon} name="keyboard" size=${17} style="display:inline-block;vertical-align:-3px" /> Type number</button>`}
          <label class="btn"><${Icon} name="photo_camera" size=${17} style="display:inline-block;vertical-align:-3px" /> Use a photo<input type="file" accept="image/*" capture="environment" hidden onChange=${onPhoto} /></label>
        </div>
      </div>
    </div>
  </div>`;
}

// ---------- the "+" menu ----------
export function AddMenu({ close, date }) {
  const ctx = { date: date || today() };
  const go = (fn) => () => { close(); fn(); };
  return html`<div class="menu">
    <button onClick=${go(() => openSearch(ctx))}><span class="mi"><${Icon} name="search" size=${20} /></span><span>Search food<small>Your history, common foods and online products</small></span></button>
    <button onClick=${go(() => openScanner(ctx))}><span class="mi"><${Icon} name="barcode_scanner" size=${20} /></span><span>Scan barcode<small>Look up a packaged food with the camera</small></span></button>
    <button onClick=${go(() => openSheet(QuickAdd, { ctx }))}><span class="mi"><${Icon} name="bolt" size=${20} /></span><span>Quick add<small>Calories and macros only</small></span></button>
    <button onClick=${go(() => openSheet(LogWeight, {}))}><span class="mi"><${Icon} name="monitor_weight" size=${20} /></span><span>Log weight<small>Record today's scale weight</small></span></button>
    <button onClick=${go(() => openSheet(FoodEditor, { ctx }))}><span class="mi"><${Icon} name="edit" size=${20} /></span><span>Create custom food<small>Save your own nutrition label</small></span></button>
  </div>`;
}
export { parse, nav, OZ };
