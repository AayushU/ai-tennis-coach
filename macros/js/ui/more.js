// More tab: import, backup, food library, weigh-ins, settings.

import { html, Icon, useStore, useState, useMemo, nav, openSheet, toast, confirmDialog, r0, fmtWt, unitLabel, cls } from './h.js';
import { state, applyImport, importReach, exportBackup, restoreBackup, wipeAll, updateSettings, sortedWeights, trendSeries } from '../lib/store.js';
import { parseCsv, toObjects, readXlsx, exportDayFromName } from '../lib/files.js';
import { today, fmtWeekdayMonthDay, fmtMonthDay, fmtFull, WEEKDAYS, monthKey, fmtMonthYear } from '../lib/dates.js';
import { foodIcon, displayName, nutrientsFor, servingText } from '../lib/foodmodel.js';
import { tokenize } from '../lib/search.js';
import { SubBar } from './detail.js';
import { FoodDetail, FoodEditor, macroLine } from './foodsearch.js';
import { LogWeight } from './dialogs.js';
import { forgetHealth, isConnected, syncNow } from '../lib/healthsync.js';
import { APP_VERSION } from '../lib/version.js';
import { checkForUpdate } from '../lib/update.js';
import { HealthSection, syncMessage } from './health.js';


const ACTIVITY = ['Mostly Sedentary', 'Lightly Active', 'Moderately Active', 'Very Active'];
/** Map whatever the import stored onto one of the listed activity levels. */
function activityOf(v) {
  const k = String(v || '').toLowerCase();
  return ACTIVITY.find((a) => a.toLowerCase() === k) || (k.includes('very') ? ACTIVITY[3] : k.includes('moderate') ? ACTIVITY[2] : k.includes('light') ? ACTIVITY[1] : ACTIVITY[0]);
}

export function More() {
  useStore();
  const Li = ({ icon, title, sub, to, onClick }) => html`<button class="li" onClick=${onClick || (() => nav(to))}>
    <${Icon} name=${icon} size=${22} /><span class="grow">${title}${sub && html`<small>${sub}</small>`}</span><${Icon} name="chevron_right" size=${20} /></button>`;
  const backup = async () => {
    const data = await exportBackup();
    const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
    const name = `macros-backup-${today()}.json`;
    const file = typeof File !== 'undefined' ? new File([blob], name, { type: 'application/json' }) : null;
    if (file && navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: name }); return; } catch (e) { if (e && e.name === 'AbortError') return; }
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    toast('Backup file saved');
  };
  const update = async () => {
    toast('Checking for updates…');
    const r = await checkForUpdate();
    toast(r === 'updating' ? 'Update found — reloading in a moment' : r === 'current' ? `You have the latest version (${APP_VERSION})`
      : r === 'offline' ? 'Could not check — you seem to be offline' : 'Updates work in the installed app (HTTPS)', 3500);
  };
  return html`
    <div class="top"><div class="titlebar"><h1 class="h-title">More</h1></div></div>
    <section class="section"><h2 class="h2">Data</h2>
      <div class="list">
        <${Li} icon="upload" title="Import data" sub="Bring in a MacroFactor export (.xlsx and food-log .csv) or a backup" to="/import" />
        <${Li} icon="download" title="Back up" sub=${`${state.entries.size.toLocaleString()} log entries · ${state.weights.size.toLocaleString()} weigh-ins · ${state.foods.size.toLocaleString()} foods`} onClick=${backup} />
      </div>
    </section>
    <section class="section"><h2 class="h2">Library</h2>
      <div class="list">
        <${Li} icon="menu_book" title="My foods" sub="History, custom foods and recipes" to="/library" />
        <${Li} icon="monitor_weight" title="Weigh-ins" sub="View, add or edit scale weights" to="/weights" />
        <${Li} icon="checklist" title="Nutrients" sub="Micronutrient totals and top sources" to="/nutrition" />
      </div>
    </section>
    <section class="section"><h2 class="h2">App</h2>
      <div class="list">
        <${Li} icon="settings" title="Settings" sub="Units, profile, Google Health weight sync, online lookups" to="/settings" />
        <${Li} icon="refresh" title="Check for updates" sub=${`Version ${APP_VERSION}`} onClick=${update} />
        <${Li} icon="info" title="About & data sources" onClick=${() => openSheet(About)} />
      </div>
    </section>`;
}

function About({ close }) {
  return html`<div>
    <div class="sheet-head"><h2>About</h2><button class="iconbtn" onClick=${close} aria-label="Close"><${Icon} name="close" size=${20} /></button></div>
    <p class="hint" style="font-size:14px;color:#ddd">Macros ${APP_VERSION} — a personal nutrition, weight-trend and energy-expenditure tracker. Everything you log is stored only on this device (in the browser's local database). Use Back up regularly: clearing website data or deleting the home-screen app removes it.</p>
    <div class="grp"><span>Food data</span></div>
    <p class="hint">Common foods: USDA National Nutrient Database for Standard Reference, Release 28, and USDA Food and Nutrient Database for Dietary Studies (FNDDS) survey foods (both public domain).</p>
    <p class="hint">Barcode and branded-product lookups: Open Food Facts (openfoodfacts.org), available under the Open Database License; and, when you add an API key, USDA FoodData Central (public domain).</p>
    <div class="grp"><span>Software</span></div>
    <p class="hint">Preact and htm (MIT / Apache-2.0), ZXing C++ via zxing-wasm and barcode-detector (Apache-2.0 / MIT), Material Symbols (Apache-2.0), DM Sans and Archivo typefaces (SIL OFL).</p>
  </div>`;
}

export function Settings() {
  useStore();
  const s = state.settings, p = s.profile;
  const setP = (patch) => updateSettings({ profile: patch });
  const [key, setKey] = useState(s.fdcKey || '');
  const heightIn = p.heightCm ? p.heightCm / 2.54 : 0;
  const metric = s.units === 'kg';
  const erase = async () => {
    if (!(await confirmDialog({ title: 'Erase everything?', message: 'All log entries, weigh-ins, foods, goals and settings on this device will be deleted, along with the Google Health connection. This cannot be undone. Make a backup first if you might want it back.', ok: 'Erase all data', danger: true }))) return;
    forgetHealth(); await wipeAll(); toast('All data erased'); nav('/dashboard', { replace: true });
  };
  return html`
    <${SubBar} title="Settings" />
    <section class="section"><h2 class="h2">Units</h2>
      <div class="seg" style="margin:0">${[['lb', 'Pounds (lb)'], ['kg', 'Kilograms (kg)']].map(([u, l]) => html`<button class=${cls(s.units === u && 'on')} onClick=${() => updateSettings({ units: u })}>${l}</button>`)}</div>
    </section>
    <section class="section"><h2 class="h2">Profile</h2>
      <div class="note">
        <div class="row2">
          <label class="field" style="margin-top:0"><span>Sex</span><select value=${p.sex || 'male'} onChange=${(e) => setP({ sex: e.target.value })}><option value="male">Male</option><option value="female">Female</option></select></label>
          <label class="field" style="margin-top:0"><span>Birthday</span><input type="date" value=${p.birthday || ''} onChange=${(e) => setP({ birthday: e.target.value || null })} /></label>
        </div>
        <div class="row2">
          ${metric ? html`<label class="field"><span>Height (cm)</span><input type="text" inputmode="decimal" value=${p.heightCm ? Math.round(p.heightCm * 10) / 10 : ''} onChange=${(e) => { const v = Number(e.target.value); if (v > 50) setP({ heightCm: v }); }} /></label>`
            : html`<label class="field"><span>Height (ft / in)</span><div class="row2" style="gap:6px">
                <input type="text" inputmode="numeric" value=${Math.floor(heightIn / 12) || ''} onChange=${(e) => { const ft = Number(e.target.value) || 0; setP({ heightCm: (ft * 12 + (heightIn % 12)) * 2.54 }); }} />
                <input type="text" inputmode="decimal" value=${Math.round((heightIn % 12) * 10) / 10} onChange=${(e) => { const inch = Number(e.target.value) || 0; setP({ heightCm: (Math.floor(heightIn / 12) * 12 + inch) * 2.54 }); }} /></div></label>`}
          <label class="field"><span>Activity</span><select onChange=${(e) => setP({ activity: e.target.value })}>
            ${ACTIVITY.map((a) => html`<option value=${a} selected=${a === activityOf(p.activity)}>${a}</option>`)}</select></label>
        </div>
        <div class="hint">Used for the starting expenditure estimate and macro targets.</div>
      </div>
    </section>
    <section class="section"><h2 class="h2">Weekly check-in</h2>
      <div class="note"><label class="field" style="margin-top:0"><span>Check-in day</span><select value=${s.checkinDow} onChange=${(e) => updateSettings({ checkinDow: Number(e.target.value) })}>
        ${[0, 1, 2, 3, 4, 5, 6].map((i) => html`<option value=${i}>${WEEKDAYS[(i + 1) % 7]}</option>`)}</select></label>
        <div class="hint">On this day the app proposes new calorie and macro targets from your latest expenditure estimate.</div></div>
    </section>
    <${HealthSection} />
    <section class="section"><h2 class="h2">Online food lookups</h2>
      <div class="note">
        <div class="seg" style="margin:0">${[[true, 'On'], [false, 'Off']].map(([v, l]) => html`<button class=${cls(s.onlineSearch === v && 'on')} onClick=${() => updateSettings({ onlineSearch: v })}>${l}</button>`)}</div>
        <div class="hint">When on, food searches and barcode scans query Open Food Facts. Only the search text or barcode is sent.</div>
        <label class="field"><span>USDA FoodData Central API key (optional)</span><input type="text" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Paste key to add USDA branded foods" value=${key} onInput=${(e) => setKey(e.target.value)} onBlur=${() => updateSettings({ fdcKey: key.trim() })} /></label>
        <div class="hint">A free key from fdc.nal.usda.gov/api-key-signup adds 400,000+ US branded products (with barcodes) to online search. It is stored only on this device.</div>
      </div>
    </section>
    <section class="section"><h2 class="h2">Danger zone</h2>
      <button class="btn danger" style="width:100%" onClick=${erase}>Erase all data on this device</button>
    </section>`;
}

/** A list of days on the import screen that deserve a look; each opens in the food log. */
function OverlapNote({ days, head, body }) {
  const n = days.length;
  return html`<div class="note overlap" style="margin-top:14px">
    <b>${head(n)}</b><br />${body(n)}
    <div class="pills">${days.slice(-8).map((d) => html`<button class="pillbtn" onClick=${() => nav('/log/' + d)}>${fmtMonthDay(d)}</button>`)}</div>
    ${n > 8 && html`<div class="hint">Showing the latest 8; the earliest is ${fmtMonthDay(days[0])}.</div>`}
  </div>`;
}

export function ImportScreen() {
  useStore();
  const [busy, setBusy] = useState(false);
  const [log, setLog] = useState([]);
  const [err, setErr] = useState('');
  const [overlap, setOverlap] = useState(null);
  const reach = importReach();
  const onFiles = async (e) => {
    const files = [...(e.target.files || [])];
    e.target.value = '';
    if (!files.length) return;
    setBusy(true); setErr(''); setLog([]); setOverlap(null);
    const lines = [];
    const say = (m) => { lines.push(m); setLog(lines.slice()); };
    try {
      let csvRows = null, sheets = null, exportDay = null;
      for (const f of files) {
        const name = f.name.toLowerCase();
        if (name.endsWith('.json')) {
          const data = JSON.parse(await f.text());
          if (!(await confirmDialog({ title: 'Restore this backup?', message: 'It replaces everything currently stored in the app on this device.', ok: 'Restore', danger: true }))) continue;
          await restoreBackup(data);
          say(`Restored backup from ${String(data.exportedAt || '').slice(0, 10)}.`);
        } else if (name.endsWith('.csv')) {
          const rows = toObjects(parseCsv(await f.text()));
          if (!rows.length || !('Food Name' in rows[0])) throw new Error(`${f.name} does not look like a food-log export (no "Food Name" column).`);
          csvRows = rows; say(`Read ${rows.length.toLocaleString()} food-log rows from ${f.name}.`);
          exportDay = exportDayFromName(f.name, today());
        } else if (name.endsWith('.xlsx')) {
          sheets = await readXlsx(await f.arrayBuffer());
          say(`Read ${Object.keys(sheets).length} sheets from ${f.name}.`);
        } else throw new Error(`${f.name}: unsupported file type. Choose .xlsx, .csv or a .json backup.`);
      }
      if (csvRows || sheets) {
        const r = await applyImport({ csvRows, sheets, exportDay });
        if (sheets) say(`Imported ${r.weights.toLocaleString()} weigh-ins, ${r.programs} weekly programs and ${r.goals} goals, plus trend-weight and expenditure history${r.through ? ` up to ${fmtFull(r.through)}` : ''}.`);
        if (csvRows) say(`Imported ${r.entries.toLocaleString()} food-log entries — your library now holds ${r.foods.toLocaleString()} foods.`);
        setOverlap(r.overlap);
        updateSettings({ onboarded: true });
        say('Done.');
      }
    } catch (ex) { setErr(ex && ex.message ? ex.message : String(ex)); }
    setBusy(false);
  };
  return html`
    <${SubBar} title="Import data" />
    <section class="section">
      <div class="note">
        <b>From MacroFactor</b><br />In MacroFactor go to More → Data Management → Data Export and export both:
        <br />• <b>All data</b> (an .xlsx workbook): weights, trend, expenditure, programs, goals, profile
        <br />• <b>Granular food log</b> (a .csv): every logged food, which also fills your food library
        <br />Then pick both files below (you can select them together). Importing again replaces the earlier import and keeps anything you logged here.
        ${reach.latest && html`<br /><br />${reach.book && reach.food && reach.food > reach.book
          ? html`Your food log is imported up to <b>${fmtFull(reach.food)}</b>, the workbook (weights, trend, expenditure) up to <b>${fmtFull(reach.book)}</b>.`
          : reach.book && reach.food && reach.food < reach.book
            ? html`Your workbook is imported up to <b>${fmtFull(reach.book)}</b>, the food log up to <b>${fmtFull(reach.food)}</b>; later days show day totals only.`
            : html`Your last import reaches <b>${fmtFull(reach.latest)}</b>.`} If you still track in MacroFactor, import a newer export to bring the days since then across.`}
      </div>
      <label class="filepick" style="margin-top:14px">
        ${busy ? html`<i class="spinner"></i> Importing…` : html`<${Icon} name="upload" size=${26} style="margin:0 auto 6px" />Choose export files (.xlsx, .csv) or a backup (.json)`}
        <input type="file" multiple accept=".csv,.xlsx,.json,text/csv,application/json,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" disabled=${busy} onChange=${onFiles} />
      </label>
      ${log.length > 0 && html`<div class="note" style="margin-top:14px">${log.map((l) => html`<div style="padding:2px 0">${l}</div>`)}</div>`}
      ${err && html`<div class="err">${err}</div>`}
      ${overlap && overlap.doubled.length > 0 && html`<${OverlapNote} days=${overlap.doubled}
        head=${(n) => `${n === 1 ? '1 day holds' : `${n} days hold`} food from both the export and Macros.`}
        body=${(n) => `A meal logged in both places is counted twice. Check ${n === 1 ? 'it' : 'them'} and delete what is doubled:`} />`}
      ${overlap && overlap.masked.length > 0 && html`<${OverlapNote} days=${overlap.masked}
        head=${(n) => `On ${n === 1 ? '1 day' : `${n} days`} the food you logged in Macros stands in place of the export's day total.`}
        body=${() => 'If the export has the whole day, delete the entries here and its total is used:'} />`}
      ${log.includes('Done.') && html`<button class="btn primary block-btn" onClick=${() => nav('/dashboard')}>Go to dashboard</button>`}
      <div class="hint" style="margin-top:14px">Files are read on this device only; nothing is uploaded.</div>
    </section>`;
}

export function FoodLibrary() {
  useStore();
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState('all');
  const [limit, setLimit] = useState(80);
  const list = useMemo(() => {
    const toks = tokenize(q);
    let arr = [...state.foods.values()];
    if (filter === 'custom') arr = arr.filter((f) => f.source === 'custom' || f.source === 'recipe' || f.custom);
    if (filter === 'barcode') arr = arr.filter((f) => f.barcode);
    if (toks.length) arr = arr.filter((f) => { const n = (f.name + ' ' + (f.brand || '')).toLowerCase(); return toks.every((t) => n.includes(t)); });
    return arr.sort((a, b) => (b.count || 0) - (a.count || 0) || a.name.localeCompare(b.name));
  }, [q, filter, state.foods.size]);
  const ctx = { date: today() };
  return html`
    <${SubBar} title="My foods" />
    <section class="section" style="padding-top:12px">
      <div class="search-input"><div class="box"><${Icon} name="search" size=${20} /><input type="search" placeholder=${`Filter ${state.foods.size.toLocaleString()} foods`} value=${q} onInput=${(e) => { setQ(e.target.value); setLimit(80); }} /></div>
        <button class="iconbtn" aria-label="New custom food" onClick=${() => openSheet(FoodEditor, { ctx })}><${Icon} name="add" size=${22} /></button></div>
      <div class="search-tabs">${[['all', 'All'], ['custom', 'Custom & recipes'], ['barcode', 'With barcode']].map(([id, l]) => html`<button class=${cls(filter === id && 'on')} onClick=${() => setFilter(id)}>${l}</button>`)}</div>
      ${list.slice(0, limit).map((f) => { const i = Math.min(f.def || 0, f.servings.length - 1); return html`<button class="food" key=${f.id} onClick=${() => openSheet(FoodDetail, { food: f, ctx })}>
        <span class="emoji">${foodIcon(f.name)}</span>
        <span style="min-width:0"><div class="nm">${displayName(f)}</div><div class="mc">${macroLine(nutrientsFor(f, i, f.defQty || 1))} · ${servingText(f.defQty || 1, f.servings[i].label)}</div></span>
        <span class="muted" style="font-size:12px;white-space:nowrap">${f.count ? `×${f.count}` : ''}</span></button>`; })}
      ${list.length > limit && html`<button class="btn block-btn" onClick=${() => setLimit(limit + 200)}>Show more (${(list.length - limit).toLocaleString()} left)</button>`}
      ${!list.length && html`<div class="hint" style="margin-top:16px">No foods here yet. Foods you log, scan or create are saved automatically.</div>`}
    </section>`;
}

export function WeightHistory() {
  useStore();
  const [limit, setLimit] = useState(90);
  const [syncing, setSyncing] = useState(false);
  const sync = async () => {
    setSyncing(true);
    try { toast(syncMessage(await syncNow()), 3200); } catch (e) {
      toast(e && e.message ? e.message : 'Sync failed', 4500);
      if (!isConnected()) nav('/settings');
    }
    setSyncing(false);
  };
  const list = sortedWeights().slice().reverse();
  const trend = trendSeries();
  let last = null;
  return html`
    <${SubBar} title="Weigh-ins" />
    <section class="section" style="padding-top:12px">
      <div class="pills" style="border:0;margin:0;padding-right:0;flex-wrap:wrap;overflow:visible"><button class="pillbtn" onClick=${() => openSheet(LogWeight, {})}><${Icon} name="add" size=${17} />Log weight</button>
        <button class="pillbtn" onClick=${() => nav('/weight-trend')}><${Icon} name="show_chart" size=${17} />Trend chart</button>
        ${isConnected()
          ? html`<button class="pillbtn" disabled=${syncing} onClick=${sync}><${Icon} name="refresh" size=${17} />${syncing ? 'Syncing…' : 'Sync Google Health'}</button>`
          : html`<button class="pillbtn" onClick=${() => nav('/settings')}><${Icon} name="settings" size=${17} />Connect Google Health</button>`}</div>
      ${list.slice(0, limit).map((w) => { const mk = monthKey(w.date); const head = mk !== last ? html`<div class="month-h">${fmtMonthYear(mk)}</div>` : null; last = mk; const tv = trend.map.get(w.date);
        return html`${head}<div class="rows" style="border-radius:0;margin-top:-1px"><button class="rowi" onClick=${() => openSheet(LogWeight, { date: w.date })}>
          <span><b>${fmtWt(w.lb)} ${unitLabel()}${w.src === 'ghealth' && html`<span class="tag">Google Health</span>`}</b><small>${fmtWeekdayMonthDay(w.date)}</small></span><span class="delta">${tv != null ? `${fmtWt(tv)} trend` : ''}</span></button></div>`; })}
      ${list.length > limit && html`<button class="btn block-btn" onClick=${() => setLimit(limit + 180)}>Show more</button>`}
      ${!list.length && html`<div class="note" style="margin-top:14px">No weigh-ins yet.</div>`}
    </section>`;
}
export { r0, fmtFull };
