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
  const [, set] = useState(getVersion);
  // Subscribe, then catch up: a change made between this component's first draw and the subscription
  // would otherwise be missed until the next one.
  useEffect(() => { const off = subscribe((v) => set(v)); set(getVersion()); return off; }, []);
  return getVersion();
}

// ---------- router ----------
const routeSubs = new Set();
export function currentPath() { return (location.hash || '#/dashboard').slice(1) || '/dashboard'; }

// Our own view of the history stack, so a navigation can be told apart as forward ("push"), back ("pop")
// or sideways between tabs ("fade"), and so each screen can get its scroll position back.
const TOP_LEVEL = new Set(['dashboard', 'log', 'strategy', 'more']);
const depthOf = (path) => (TOP_LEVEL.has(path.split('/')[1] || 'dashboard') ? 0 : 1);
const sectionOf = (path) => path.split('/')[1] || 'dashboard';
let stack = [currentPath()];
let replacing = false;
const scrollMemo = new Map();
/** How the screen now showing was reached: 'push' | 'pop' | 'fade' | 'none'. */
export let navKind = 'none';
try { history.scrollRestoration = 'manual'; } catch { /* older browsers keep their default */ }

export function nav(path, { replace = false } = {}) {
  if (path === currentPath()) return;
  if (replace) { replacing = true; location.replace('#' + path); } else location.hash = '#' + path;
}
export function back(fallback = '/dashboard') {
  if (stack.length > 1) history.back(); else nav(fallback, { replace: true });
}
window.addEventListener('hashchange', () => {
  const to = currentPath();
  const from = stack[stack.length - 1];
  if (to === from) return;
  scrollMemo.set(from, window.scrollY);
  let restore = null;
  if (replacing) { stack[stack.length - 1] = to; navKind = sectionOf(to) === sectionOf(from) ? 'none' : depthOf(to) < depthOf(from) ? 'pop' : 'fade'; } else if (stack.length > 1 && stack[stack.length - 2] === to) {
    stack.pop();
    navKind = depthOf(to) < depthOf(from) ? 'pop' : sectionOf(to) === sectionOf(from) ? 'none' : 'fade';
    restore = scrollMemo.get(to) ?? 0;
  } else {
    stack.push(to);
    if (stack.length > 50) stack = stack.slice(-50);
    navKind = sectionOf(to) === sectionOf(from) ? 'none' : depthOf(to) > depthOf(from) ? 'push' : 'fade';
  }
  replacing = false;
  const newScreen = sectionOf(to) !== sectionOf(from);
  // A new screen starts at the top. Done before it renders, so a screen that positions itself
  // (the food log scrolls to the first entry) is not undone.
  if (newScreen && restore == null) window.scrollTo(0, 0);
  for (const f of routeSubs) f(to);
  // Going back: once the screen has rendered again, return to where the user was.
  if (newScreen && restore != null) requestAnimationFrame(() => window.scrollTo(0, restore));
});
export function useRoute() {
  const [p, setP] = useState(currentPath());
  // Catch up on mount: a navigation made between the first render and this effect would otherwise be missed.
  useEffect(() => { routeSubs.add(setP); setP(currentPath()); return () => routeSubs.delete(setP); }, []);
  return p;
}

// ---------- sheets (modal stack) ----------
let sheets = [];
let sheetSeq = 1;
const sheetSubs = new Set();
const emitSheets = () => { for (const f of sheetSubs) f(sheets); };
const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const CLOSE_MS = 230; // keep in step with the sheet-out animations in app.css
function closeSheets(ids) {
  const live = sheets.filter((s) => ids.includes(s.id) && !s.closing).map((s) => s.id);
  if (!live.length) return;
  if (reducedMotion()) { sheets = sheets.filter((s) => !live.includes(s.id)); emitSheets(); return; }
  // play the exit animation first, then unmount
  sheets = sheets.map((s) => (live.includes(s.id) ? { ...s, closing: true } : s));
  emitSheets();
  setTimeout(() => { sheets = sheets.filter((s) => !live.includes(s.id)); emitSheets(); }, CLOSE_MS);
}
/** Open a sheet. `Comp` receives {close, ...props}. Returns a close function. */
export function openSheet(Comp, props = {}, opts = {}) {
  const id = sheetSeq++;
  const close = () => closeSheets([id]);
  sheets = [...sheets, { id, Comp, props, opts, close }];
  emitSheets();
  return close;
}
export function closeAllSheets() { closeSheets(sheets.map((s) => s.id)); }

/** The grab handle of a bottom sheet: drag it down to dismiss. */
function SheetGrab({ close }) {
  const drag = useRef(null);
  const sheetEl = (e) => e.currentTarget.parentElement;
  const down = (e) => {
    drag.current = { y: e.clientY, t: performance.now(), dy: 0 };
    e.currentTarget.setPointerCapture && e.currentTarget.setPointerCapture(e.pointerId);
    sheetEl(e).style.transition = 'none';
  };
  const move = (e) => {
    if (!drag.current) return;
    const dy = Math.max(0, e.clientY - drag.current.y);
    drag.current.dy = dy;
    sheetEl(e).style.transform = `translateY(${dy}px)`;
  };
  const up = (e) => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    const el = sheetEl(e);
    const speed = d.dy / Math.max(1, performance.now() - d.t); // px per ms
    if (d.dy > 110 || (d.dy > 30 && speed > 0.6)) {
      // carry on from where the finger left it
      el.style.setProperty('--from-y', d.dy + 'px');
      el.style.transition = ''; el.style.transform = '';
      close();
    } else {
      el.style.transition = 'transform 0.28s cubic-bezier(0.32, 0.72, 0, 1)';
      el.style.transform = '';
    }
  };
  return html`<div class="sheet-grabzone" onPointerDown=${down} onPointerMove=${move} onPointerUp=${up} onPointerCancel=${up}><div class="sheet-grab"></div></div>`;
}

export function SheetHost() {
  const [list, setList] = useState(sheets);
  useEffect(() => { sheetSubs.add(setList); setList(sheets); return () => sheetSubs.delete(setList); }, []);
  const open = list.filter((s) => !s.closing).length;
  useEffect(() => { document.body.classList.toggle('sheet-open', open > 0); }, [open]);
  return html`${list.map((s) => html`
    <div class=${cls('sheet-layer', s.opts.full && 'full', s.closing && 'closing')} key=${s.id} inert=${s.closing ? '' : null}>
      <div class="sheet-backdrop" onClick=${s.opts.sticky ? null : s.close}></div>
      <div class=${'sheet ' + (s.opts.full ? 'sheet-full' : '') + (s.opts.center ? ' sheet-center' : '')} role="dialog" aria-modal="true">
        ${!s.opts.full && !s.opts.center && html`<${SheetGrab} close=${s.close} />`}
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
  // keyed by time so a second toast restarts the animation; it fades out just before it is removed
  return t ? html`<div class="toast" role="status" key=${t.t} style=${`--toast-out:${Math.max(0, t.ms - 220)}ms`}>${t.msg}</div>` : null;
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
