import { html, Icon, useStore, useEffect, useLayoutEffect, useRef, useState, nav, openSheet, r0, cls, toast } from './h.js';
import { ProgressBar } from './charts.js';
import { entriesOn, totalsOn, targetsOn, addEntries, state } from '../lib/store.js';
import { today, weekStart, addDays, range, parse, WD2, fmtHour, fmtTime12, fmtWeekdayMonthDay, now, diffDays } from '../lib/dates.js';
import { foodIcon, servingText, uid } from '../lib/foodmodel.js';
import { openSearch, EntryEditor } from './foodsearch.js';
import { DayMenu, pickDate } from './dialogs.js';

const Flame = ({ size = 13 }) => html`<${Icon} name="local_fire_department" fill size=${size} />`;

function DayPill({ date, sel, isToday, onClick }) {
  const tot = totalsOn(date), tg = targetsOn(date);
  const f = tg && tg.calories ? Math.min(1, (tot.n.kcal || 0) / tg.calories) : 0;
  const d = parse(date);
  const W = 40, H = 59, sw = 2.5;
  return html`<button class=${cls('daypill', sel && 'sel')} onClick=${onClick}>
    ${sel && html`<span class="bg"></span>`}
    <svg class="ring" width=${W} height=${H}>
      <rect x=${sw / 2} y=${sw / 2} width=${W - sw} height=${H - sw} rx=${(W - sw) / 2} fill="none" stroke="#3a3a3a" stroke-width=${sw} />
      ${f > 0 && html`<rect x=${sw / 2} y=${sw / 2} width=${W - sw} height=${H - sw} rx=${(W - sw) / 2} fill="none" stroke="var(--cal)" stroke-width=${sw}
        pathLength="100" stroke-dasharray=${`${f * 100} 100`} stroke-dashoffset="-36" stroke-linecap="round" />`}
    </svg>
    <span class="in"><b>${d.getDate()}</b><small>${WD2[d.getDay()]}</small></span>
    ${isToday && html`<i></i>`}
  </button>`;
}

export function titleFor(date) {
  const t = today();
  if (date === t) return 'Today';
  if (date === addDays(t, -1)) return 'Yesterday';
  if (date === addDays(t, 1)) return 'Tomorrow';
  return fmtWeekdayMonthDay(date);
}

export function FoodLog({ date }) {
  useStore();
  const t = today();
  const list = entriesOn(date);
  const tot = totalsOn(date).n, tg = targetsOn(date);
  const week = range(weekStart(date), addDays(weekStart(date), 6));
  const go = (d) => nav('/log/' + d, { replace: true });
  const scrollRef = useRef(null);
  // which way the day changed, so the new day's timeline can slide in from that side
  const prevDate = useRef(date);
  const dayDir = useRef('');
  if (prevDate.current !== date) { dayDir.current = date > prevDate.current ? 'day-next' : 'day-prev'; prevDate.current = date; }
  const [page, setPage] = useState(0);
  const pagesRef = useRef(null);
  const touch = useRef(null);

  const nowH = now().getHours();
  const byHour = new Map();
  for (const e of list) { const h = Number(e.time.slice(0, 2)); if (!byHour.has(h)) byHour.set(h, []); byHour.get(h).push(e); }
  const firstH = list.length ? Math.min(...byHour.keys()) : 24;
  const hours = range2(0, 23);
  // the hour shown just under the header when the day opens
  const topH = Math.max(0, list.length ? Math.min(firstH - 1, date === t ? nowH - 1 : 23) : date === t ? Math.min(nowH - 2, 7) : 7);

  useLayoutEffect(() => {
    // bring the first entry (or the current hour) into view
    const el = scrollRef.current;
    if (!el) return;
    const target = el.querySelector('[data-top]');
    const head = el.previousElementSibling;
    if (target) { const y = target.getBoundingClientRect().top + window.scrollY - (head ? head.offsetHeight : 0) - 16; window.scrollTo(0, Math.max(0, y)); } else window.scrollTo(0, 0);
  }, [date]);

  const TOT = [['kcal', 'calories', 'var(--cal)', null], ['protein', 'protein', 'var(--protein)', 'P'], ['fat', 'fat', 'var(--fat)', 'F'], ['carbs', 'carbs', 'var(--carbs)', 'C']];
  const EXTRA = [['fiber', 'Fiber', 'g', 'var(--carbs)', 28], ['sugars', 'Sugar', 'g', 'var(--fat)', 50], ['satFat', 'Sat Fat', 'g', 'var(--protein)', 20], ['sodium', 'Sodium', 'mg', 'var(--cal)', 2300]];
  const swipe = (dx) => { if (Math.abs(dx) > 60) go(addDays(date, dx < 0 ? 7 : -7)); };

  return html`
    <div class="top" style="position:sticky;top:0;z-index:20;padding-bottom:10px">
      <div class="titlebar">
        <h1 class="h-title">${titleFor(date)}</h1>
        <div class="h-actions">
          <button class="iconbtn" aria-label="Pick a date" onClick=${() => pickDate(date).then((d) => d && go(d))}><${Icon} name="calendar_today" fill size=${19} /></button>
          <button class="iconbtn" aria-label="Go to today" onClick=${() => go(t)}><${Icon} name="tune" size=${20} /></button>
          <button class="iconbtn" aria-label="Day actions" onClick=${() => openSheet(DayMenu, { date })}><${Icon} name="more_vert" size=${20} /></button>
        </div>
      </div>
      <div class="weekstrip" onTouchStart=${(e) => { touch.current = e.touches[0].clientX; }} onTouchEnd=${(e) => { if (touch.current != null) swipe(e.changedTouches[0].clientX - touch.current); touch.current = null; }}>
        ${week.map((d) => html`<${DayPill} date=${d} sel=${d === date} isToday=${d === t} onClick=${() => go(d)} />`)}
      </div>
      <div class="wn-pages" ref=${pagesRef} onScroll=${() => { const el = pagesRef.current; if (el) setPage(Math.round(el.scrollLeft / el.clientWidth)); }}>
        <div class="wn-page"><div class="daytotals">
          ${TOT.map(([k, tk, color, letter]) => html`<div>
            <div class="t">${letter ? html`<b>${letter}</b>` : html`<${Flame} />`} ${r0(tot[k] || 0)} / ${tg ? r0(tg[tk]) : '–'}</div>
            <${ProgressBar} value=${tot[k] || 0} max=${tg ? tg[tk] : 1} color=${color} />
          </div>`)}
        </div></div>
        <div class="wn-page"><div class="daytotals">
          ${EXTRA.map(([k, label, unit, color, dv]) => html`<div>
            <div class="t"><b style="font-weight:600">${label}</b> ${r0(tot[k] || 0)}${unit === 'mg' ? '' : ''}</div>
            <${ProgressBar} value=${tot[k] || 0} max=${dv} color=${color} />
          </div>`)}
        </div></div>
      </div>
      <div class="dots" style="padding-top:11px"><i class=${cls(page === 0 && 'on')}></i><i class=${cls(page === 1 && 'on')}></i></div>
    </div>

    <div class=${cls('timeline', dayDir.current)} key=${date} ref=${scrollRef}>
      ${hours.map((h) => {
        const es = byHour.get(h) || [];
        const sum = es.reduce((a, e) => { for (const [k] of TOT) a[k] = (a[k] || 0) + (e.n[k] || 0); return a; }, {});
        const isNow = date === t && h === nowH;
        return html`<div key=${h}>
          <div class="hour" data-now=${isNow ? '1' : null} data-top=${h === topH ? '1' : null}>
            ${es.length > 0 && html`<div class="hoursum">
              <span><i class="chip"><${Flame} size=${10} /></i>${r0(sum.kcal)}</span>
              <span><i class="chip">P</i>${r0(sum.protein)}</span><span><i class="chip">F</i>${r0(sum.fat)}</span><span><i class="chip">C</i>${r0(sum.carbs)}</span>
            </div>`}
            <button class=${cls('hourchip', isNow && 'now')} onClick=${() => openSearch({ date, time: `${String(h).padStart(2, '0')}:00` })}>${fmtHour(h)}</button>
          </div>
          ${es.map((e) => html`<div class="entry" key=${e.id}>
            <button class="entrycard" onClick=${() => openSheet(EntryEditor, { entryId: e.id })}>
              <span class="emoji">${foodIcon(e.name)}</span>
              <span>
                <div class="nm">${e.name}</div>
                <div class="mc"><span class="fl">${r0(e.n.kcal || 0)}<${Flame} size=${12} /></span><span>${r0(e.n.protein || 0)}P</span><span>${r0(e.n.fat || 0)}F</span><span>${r0(e.n.carbs || 0)}C</span><span>•</span><span>${servingText(e.qty, e.unit)}</span></div>
              </span>
              <span class="editdot"><${Icon} name="edit" fill size=${14} /></span>
            </button>
            <time>${fmtTime12(e.time)}</time>
          </div>`)}
        </div>`;
      })}
      ${!list.length && html`<div class="empty-day">Nothing logged ${date === t ? 'yet today' : 'on this day'}.<br />Tap an hour, the search bar or + to add food.</div>`}
    </div>`;
}

function range2(a, b) { const o = []; for (let i = a; i <= b; i++) o.push(i); return o; }

/** Copy every entry from one day to another (used by the day menu). */
export function copyDay(from, to) {
  const src = entriesOn(from);
  if (!src.length) { toast('Nothing to copy from that day'); return 0; }
  addEntries(src.map((e) => ({ ...e, id: uid('e'), date: to, src: 'app' })));
  toast(`Copied ${src.length} item${src.length === 1 ? '' : 's'}`);
  return src.length;
}
export { diffDays, state };
