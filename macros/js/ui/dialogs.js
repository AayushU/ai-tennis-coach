import { html, Icon, useState, openSheet, nav, toast, confirmDialog, wt, toLb, unitLabel, cls } from './h.js';
import { state, setWeight, deleteWeight, updateSettings, entriesOn, deleteEntry, isPartial, setPartial } from '../lib/store.js';
import { today, addDays, fmtWeekdayMonthDay } from '../lib/dates.js';
import { copyDay } from './foodlog.js';
import { noteDeleted } from '../lib/healthsync.js';

export function LogWeight({ close, date: d0 }) {
  const [date, setDate] = useState(d0 || today());
  const existing = state.weights.get(date);
  const [val, setVal] = useState(existing ? String(Math.round(wt(existing.lb) * 10) / 10) : '');
  const [touched, setTouched] = useState(false);
  const shown = touched ? val : existing ? String(Math.round(wt(existing.lb) * 10) / 10) : val;
  const v = Number(String(shown).replace(',', '.'));
  const ok = Number.isFinite(v) && v > 20 && v < 1000;
  return html`<div>
    <div class="sheet-head"><h2>Log weight</h2><button class="iconbtn" onClick=${close} aria-label="Close"><${Icon} name="close" size=${20} /></button></div>
    <input class="bignum" type="text" inputmode="decimal" placeholder="0.0" value=${shown} autofocus onInput=${(e) => { setTouched(true); setVal(e.target.value); }} />
    <div class="muted" style="text-align:center;margin-top:-6px">${unitLabel()}</div>
    <label class="field"><span>Date</span><input type="date" value=${date} max=${today()} onInput=${(e) => { if (e.target.value) { setDate(e.target.value); setTouched(false); } }} /></label>
    ${existing && existing.src === 'ghealth' && html`<div class="hint">Synced from Google Health. Saving a different number here keeps yours; deleting it stops this reading from coming back.</div>`}
    <div class="row2" style="margin-top:16px">
      ${existing ? html`<button class="btn danger" onClick=${() => { if (existing.src === 'ghealth') noteDeleted(date, existing.lb); deleteWeight(date); toast('Weigh-in deleted'); close(); }}>Delete</button>` : html`<button class="btn" onClick=${close}>Cancel</button>`}
      <button class="btn primary" disabled=${!ok} onClick=${() => { setWeight(date, toLb(v), { src: 'app' }); toast('Weight saved'); close(); }}>Save</button>
    </div>
  </div>`;
}

export function DashboardOptions({ close }) {
  const s = state.settings;
  return html`<div>
    <div class="sheet-head"><h2>Display options</h2><button class="iconbtn" onClick=${close} aria-label="Close"><${Icon} name="close" size=${20} /></button></div>
    <div class="field"><span>Weight unit</span>
      <div class="seg" style="margin:0">${['lb', 'kg'].map((u) => html`<button class=${cls(s.units === u && 'on')} onClick=${() => updateSettings({ units: u })}>${u}</button>`)}</div></div>
    <div class="field"><span>Weekly nutrition shows</span>
      <div class="seg" style="margin:0">${[['consumed', 'Consumed'], ['remaining', 'Remaining']].map(([k, l]) => html`<button class=${cls(s.nutritionMode === k && 'on')} onClick=${() => updateSettings({ nutritionMode: k })}>${l}</button>`)}</div></div>
    <button class="btn block-btn" onClick=${() => { close(); nav('/settings'); }}>All settings</button>
  </div>`;
}

export function pickDate(current) {
  return new Promise((resolve) => {
    const C = ({ close }) => {
      const [d, setD] = useState(current || today());
      return html`<div class="dialog">
        <h3>Go to date</h3>
        <label class="field"><input type="date" value=${d} onInput=${(e) => e.target.value && setD(e.target.value)} /></label>
        <div class="dialog-actions">
          <button class="btn ghost" onClick=${() => { close(); resolve(null); }}>Cancel</button>
          <button class="btn" onClick=${() => { close(); resolve(today()); }}>Today</button>
          <button class="btn primary" onClick=${() => { close(); resolve(d); }}>Go</button>
        </div></div>`;
    };
    openSheet(C, {}, { center: true, sticky: true });
  });
}

export function DayMenu({ close, date }) {
  const t = today();
  const n = entriesOn(date).length;
  const act = (fn) => async () => { close(); await fn(); };
  return html`<div class="menu">
    <div class="muted" style="padding:2px 6px 8px;font-size:13px">${fmtWeekdayMonthDay(date)}</div>
    <button onClick=${act(() => copyDay(addDays(date, -1), date))}><span class="mi"><${Icon} name="content_copy" size=${20} /></span><span>Copy from the day before<small>Add every item logged on ${fmtWeekdayMonthDay(addDays(date, -1))}</small></span></button>
    <button onClick=${act(async () => { const d = await pickDate(addDays(date, -7)); if (d) copyDay(d, date); })}><span class="mi"><${Icon} name="event" size=${20} /></span><span>Copy from another day…</span></button>
    ${date !== t && n > 0 && html`<button onClick=${act(() => { copyDay(date, t); nav('/log/' + t, { replace: true }); })}><span class="mi"><${Icon} name="add" size=${20} /></span><span>Copy this day to today</span></button>`}
    <button onClick=${act(() => openSheet(LogWeight, { date }))}><span class="mi"><${Icon} name="monitor_weight" size=${20} /></span><span>Log weight for this day</span></button>
    ${n > 0 && html`<button onClick=${act(() => { setPartial(date, !isPartial(date)); toast(isPartial(date) ? 'Day marked as partly logged' : 'Day counts as fully logged'); })}><span class="mi"><${Icon} name=${isPartial(date) ? 'check' : 'schedule'} size=${20} /></span><span>${isPartial(date) ? 'Mark as fully logged' : 'Mark as partly logged'}<small>Partly logged days are left out of the expenditure estimate</small></span></button>`}
    ${n > 0 && html`<button onClick=${act(async () => { if (await confirmDialog({ title: `Delete all ${n} items?`, message: 'This clears the food log for this day.', ok: 'Delete', danger: true })) { for (const e of entriesOn(date).slice()) deleteEntry(e.id); toast('Day cleared'); } })}><span class="mi"><${Icon} name="delete" size=${20} /></span><span>Clear this day</span></button>`}
  </div>`;
}
