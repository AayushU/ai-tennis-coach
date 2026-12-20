// Date helpers. Dates are plain 'YYYY-MM-DD' strings in the user's local calendar; times are 'HH:MM' (24h).

const pad = (n) => String(n).padStart(2, '0');

export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const WD2 = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
export const WD3 = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const WD1_MON = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];

let fakeNow = null;
/** Test hook: pin "now" (ms since epoch) so screenshots and tests are reproducible. */
export function setNow(ms) { fakeNow = ms; }
export function now() { return fakeNow != null ? new Date(fakeNow) : new Date(); }

export function ymd(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
export function today() { return ymd(now()); }
export function nowTime() { const d = now(); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; }

/** Parse 'YYYY-MM-DD' into a local-noon Date (noon avoids DST edge cases). */
export function parse(s) { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d, 12); }

export function addDays(s, n) { const d = parse(s); d.setDate(d.getDate() + n); return ymd(d); }

/** Whole days from a to b (b - a). */
export function diffDays(a, b) { return Math.round((parse(b) - parse(a)) / 86400000); }

/** Day of week 0=Sunday..6=Saturday. */
export function dow(s) { return parse(s).getDay(); }
/** Monday-based index 0=Monday..6=Sunday. */
export function dowMon(s) { return (dow(s) + 6) % 7; }
/** The Monday on or before s. */
export function weekStart(s) { return addDays(s, -dowMon(s)); }

export function range(from, to) { const out = []; for (let d = from; d <= to; d = addDays(d, 1)) out.push(d); return out; }
export function lastNDays(end, n) { return range(addDays(end, -(n - 1)), end); }

export function fmtMonthDay(s) { const d = parse(s); return `${MONTHS[d.getMonth()]} ${d.getDate()}`; }
export function fmtFull(s) { const d = parse(s); return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`; }
export function fmtWeekdayMonthDay(s) { const d = parse(s); return `${WD3[d.getDay()]}, ${MONTHS[d.getMonth()]} ${d.getDate()}`; }
export function fmtRange(a, b) {
  const da = parse(a), db = parse(b);
  if (da.getFullYear() === db.getFullYear()) return `${fmtMonthDay(a)} - ${fmtFull(b)}`;
  return `${fmtFull(a)} - ${fmtFull(b)}`;
}
/** A list of days with consecutive days written as ranges: "Dec 9–13", "Dec 4, Dec 9–13", "Nov 29 – Dec 2". */
export function fmtDayRuns(days) {
  const runs = [];
  for (const d of [...days].sort()) {
    const last = runs[runs.length - 1];
    if (last && addDays(last[1], 1) === d) last[1] = d; else if (!last || last[1] !== d) runs.push([d, d]);
  }
  return runs.map(([a, b]) => {
    if (a === b) return fmtMonthDay(a);
    return monthKey(a) === monthKey(b) ? `${fmtMonthDay(a)}–${parse(b).getDate()}` : `${fmtMonthDay(a)} – ${fmtMonthDay(b)}`;
  }).join(', ');
}
export function monthKey(s) { return s.slice(0, 7); }
export function fmtMonthYear(s) { const d = parse(s.length === 7 ? s + '-01' : s); return `${MONTHS_LONG[d.getMonth()]} ${d.getFullYear()}`; }

/** '13:05' -> '1:05' (12h, no suffix) */
export function fmtTime12(t, withSuffix = false) {
  if (!t) return '';
  const [h, m] = t.split(':').map(Number);
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${pad(m)}${withSuffix ? (h < 12 ? ' AM' : ' PM') : ''}`;
}
export function fmtHour(h) { const h12 = h % 12 === 0 ? 12 : h % 12; return `${h12} ${h < 12 ? 'AM' : 'PM'}`; }

/** '10:11 PM' | '00:00 AM' | '22:11' -> 'HH:MM' */
export function parseTime(s) {
  if (!s) return '12:00';
  const m = String(s).trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*([AaPp][Mm])?$/);
  if (!m) return '12:00';
  let h = Number(m[1]); const min = Number(m[2]); const ap = m[3] ? m[3].toUpperCase() : null;
  if (ap === 'PM' && h < 12) h += 12;
  if (ap === 'AM' && h === 12) h = 0;
  return `${pad(Math.min(h, 23))}:${pad(Math.min(min, 59))}`;
}

/** Accepts Date, Excel serial number, 'YYYY-MM-DD', 'M/D/YYYY'. Returns 'YYYY-MM-DD' or null. */
export function parseAnyDate(v) {
  if (v == null || v === '') return null;
  if (v instanceof Date) return ymd(v);
  if (typeof v === 'number') {
    // Excel serial date (1900 system): day 25569 = 1970-01-01
    const ms = Math.round((v - 25569) * 86400000);
    const d = new Date(ms);
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  }
  const s = String(v).trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (m) return `${m[3]}-${pad(m[1])}-${pad(m[2])}`;
  if (/^\d+(\.\d+)?$/.test(s)) return parseAnyDate(Number(s));
  return null;
}
