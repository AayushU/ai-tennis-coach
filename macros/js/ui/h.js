// UI foundation: Preact + htm re-exports, icons, a tiny hash router, a sheet (modal) stack and formatters.

import { html, render, useState, useEffect, useRef, useMemo, useCallback, useLayoutEffect } from '../vendor/preact-htm.js';
import { PATHS } from './icon-paths.js';
import { subscribe, getVersion, state } from '../lib/store.js';

export { html, render, useState, useEffect, useRef, useMemo, useCallback, useLayoutEffect };

export function Icon({ name, size = 24, fill = false, cls = '', style }) {
  const d = (fill && PATHS[name + '_fill']) || PATHS[name] || '';
  return html`<svg class=${'icon ' + cls} style=${style} width=${size} height=${size} viewBox="0 -960 960 960" fill="currentColor" aria-hidden="true"><path d=${d} /></svg>`;
}

// ---------- store hook ----------
export function useStore() {
  const [, set] = useState(0);
  useEffect(() => subscribe((v) => set(v)), []);
  return getVersion();
}

// ---------- router ----------
const routeSubs = new Set();
export function currentPath() { return (location.hash || '#/dashboard').slice(1) || '/dashboard'; }
export function nav(path, { replace = false } = {}) {
  if (replace) location.replace('#' + path); else location.hash = '#' + path;
}
export function back(fallback = '/dashboard') {
  if (history.length > 1) history.back(); else nav(fallback, { replace: true });
}
window.addEventListener('hashchange', () => { for (const f of routeSubs) f(currentPath()); });
export function useRoute() {
  const [p, setP] = useState(currentPath());
  useEffect(() => { routeSubs.add(setP); return () => routeSubs.delete(setP); }, []);
  return p;
}

// ---------- sheets (modal stack) ----------
let sheets = [];
let sheetSeq = 1;
const sheetSubs = new Set();
const emitSheets = () => { for (const f of sheetSubs) f(sheets); };
/** Open a sheet. `Comp` receives {close, ...props}. Returns a close function. */
export function openSheet(Comp, props = {}, opts = {}) {
  const id = sheetSeq++;
  const close = () => { sheets = sheets.filter((s) => s.id !== id); emitSheets(); };
  sheets = [...sheets, { id, Comp, props, opts, close }];
  emitSheets();
  return close;
}
export function closeAllSheets() { sheets = []; emitSheets(); }
export function SheetHost() {
  const [list, setList] = useState(sheets);
  useEffect(() => { sheetSubs.add(setList); return () => sheetSubs.delete(setList); }, []);
  useEffect(() => { document.body.classList.toggle('sheet-open', list.length > 0); }, [list.length]);
  return html`${list.map((s) => html`
    <div class=${'sheet-layer ' + (s.opts.full ? 'full' : '')} key=${s.id}>
      <div class="sheet-backdrop" onClick=${s.opts.sticky ? null : s.close}></div>
      <div class=${'sheet ' + (s.opts.full ? 'sheet-full' : '') + (s.opts.center ? ' sheet-center' : '')} role="dialog" aria-modal="true">
        ${!s.opts.full && !s.opts.center && html`<div class="sheet-grab"></div>`}
        <${s.Comp} close=${s.close} ...${s.props} />
      </div>
    </div>`)}`;
}

// ---------- toast ----------
let toastSet = null;
export function toast(msg, ms = 2200) { if (toastSet) toastSet({ msg, t: Date.now(), ms }); }
export function ToastHost() {
  const [t, setT] = useState(null);
  toastSet = setT;
  useEffect(() => { if (!t) return; const id = setTimeout(() => setT(null), t.ms); return () => clearTimeout(id); }, [t]);
  return t ? html`<div class="toast" role="status">${t.msg}</div>` : null;
}

export function confirmDialog({ title, message, ok = 'OK', cancel = 'Cancel', danger = false }) {
  return new Promise((resolve) => {
    const C = ({ close }) => html`
      <div class="dialog">
        <h3>${title}</h3>
        ${message && html`<p>${message}</p>`}
        <div class="dialog-actions">
          <button class="btn ghost" onClick=${() => { close(); resolve(false); }}>${cancel}</button>
          <button class=${'btn ' + (danger ? 'danger' : 'primary')} onClick=${() => { close(); resolve(true); }}>${ok}</button>
        </div>
      </div>`;
    openSheet(C, {}, { center: true, sticky: true });
  });
}

// ---------- formatting ----------
export const r0 = (v) => (v == null || !Number.isFinite(v) ? '–' : String(Math.round(v)));
export const r1 = (v) => (v == null || !Number.isFinite(v) ? '–' : (Math.round(v * 10) / 10).toFixed(1));
export const r2 = (v) => (v == null || !Number.isFinite(v) ? '–' : (Math.round(v * 100) / 100).toFixed(2));
export const signed = (v, digits = 1) => {
  if (v == null || !Number.isFinite(v)) return '–';
  const s = Math.abs(v).toFixed(digits);
  return (v > 0 ? '+' : v < 0 ? '−' : '') + s;
};
export const minus = (v, digits = 1) => (v == null || !Number.isFinite(v) ? '–' : (v < 0 ? '−' : '') + Math.abs(v).toFixed(digits));

const KG = 0.45359237;
export const unitLabel = () => state.settings.units;
/** lb (stored) -> display number in the user's unit. */
export const wt = (lb) => (lb == null ? null : state.settings.units === 'kg' ? lb * KG : lb);
/** display number -> lb */
export const toLb = (v) => (state.settings.units === 'kg' ? v / KG : v);
export const fmtWt = (lb, digits = 1) => (lb == null ? '–' : wt(lb).toFixed(digits));

export function cls(...xs) { return xs.filter(Boolean).join(' '); }
