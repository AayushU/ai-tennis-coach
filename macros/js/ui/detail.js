// Weight Trend and Expenditure detail screens.

import { html, Icon, useStore, useState, useMemo, back, nav, toast, openSheet, r0, r1, fmtWt, wt, unitLabel, signed, minus, cls } from './h.js';
import { LineChart, MiniArea, HOLD_COLOR } from './charts.js';
import { state, trendSeries, expenditureSeries, sortedWeights } from '../lib/store.js';
import { today, addDays, parse, MONTHS, WD3, fmtRange, fmtWeekdayMonthDay, monthKey, fmtMonthYear, weekStart, lastNDays } from '../lib/dates.js';
import { weightInfo, expInfo, expStatus, expHoldText, expResumedText } from '../lib/insights.js';
import { isConnected, syncNow } from '../lib/healthsync.js';
import { syncMessage } from './health.js';
import { LogWeight } from './dialogs.js';

export const RANGES = [['1W', 7], ['1M', 30], ['3M', 90], ['6M', 180], ['1Y', 365], ['All', 0]];

export function SubBar({ title, info }) {
  return html`<div class="subbar">
    <button onClick=${() => back()} aria-label="Back"><${Icon} name="arrow_back_ios_new" size=${20} /></button>
    <h1>${title}</h1>
    ${info ? html`<button onClick=${() => openSheet(InfoSheet, { title, text: info })} aria-label="About this screen"><${Icon} name="school" fill size=${22} /></button>` : html`<span></span>`}
  </div>`;
}
function InfoSheet({ close, title, text }) {
  return html`<div><div class="sheet-head"><h2>${title}</h2><button class="iconbtn" onClick=${close} aria-label="Close"><${Icon} name="close" size=${20} /></button></div>
    ${text.map((p) => html`<p class="hint" style="font-size:14px;color:#ddd;margin-bottom:10px">${p}</p>`)}</div>`;
}

export function RangeBar({ range, setRange, gran, setGran }) {
  return html`<div class="ranges">
    <div class="seg2">${RANGES.map(([l]) => html`<button class=${cls(range === l && 'on')} onClick=${() => setRange(l)}>${l}</button>`)}</div>
    ${setGran && html`<label class="gran"><span>${gran}</span><${Icon} name="keyboard_arrow_down" size=${20} />
      <select value=${gran} onChange=${(e) => setGran(e.target.value)} aria-label="Granularity"><option value="D">Daily</option><option value="W">Weekly average</option><option value="M">Monthly average</option></select></label>`}
  </div>`;
}

/** Dates covered by a range label, clipped to available data. */
export function rangeDates(label, firstDate) {
  const t = today();
  const n = RANGES.find((r) => r[0] === label)[1];
  let start = n ? addDays(t, -(n - 1)) : firstDate || t;
  if (firstDate && start < firstDate && !n) start = firstDate;
  return lastNDays(t, Math.max(1, Math.round((parse(t) - parse(start)) / 86400000) + 1));
}

/** Bucket daily dates into D / W / M groups -> [{key, dates[]}] */
export function buckets(dates, gran) {
  if (gran === 'D') return dates.map((d) => ({ key: d, dates: [d] }));
  const m = new Map();
  for (const d of dates) { const k = gran === 'W' ? weekStart(d) : monthKey(d) + '-01'; if (!m.has(k)) m.set(k, []); m.get(k).push(d); }
  return [...m.entries()].map(([key, ds]) => ({ key, dates: ds }));
}
/** Whole kcal the way the source app shows expenditure: truncated, not rounded. */
const f0 = (v) => (v == null || Number.isNaN(v) ? '–' : String(Math.floor(v + 1e-9)));
/** [[monthKey, items[]]] preserving order. */
function byMonth(items) {
  const out = [];
  for (const it of items) { const mk = monthKey(it.date); if (!out.length || out[out.length - 1][0] !== mk) out.push([mk, []]); out[out.length - 1][1].push(it); }
  return out;
}
const mean = (xs) => { const v = xs.filter((x) => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };

export function xLabelsFor(bks, label) {
  const n = bks.length;
  if (!n) return [];
  if (label === '1W' && n <= 7) return bks.map((b, i) => ({ i, text: WD3[parse(b.key).getDay()] }));
  const out = [];
  const longSpan = n > 0 && (parse(bks[n - 1].key) - parse(bks[0].key)) / 86400000 > 400;
  // six evenly spaced ticks, each at the end of a seventh of the range (as the source app does)
  const step = Math.max(1, Math.ceil(n / 7));
  for (let k = 1; k <= 6; k++) {
    const i = step * k - 1;
    if (i > n - 1 - Math.floor(step / 2) && k > 1) break;
    if (i > n - 1) break;
    const d = parse(bks[i].key);
    out.push({ i, text: longSpan ? `${MONTHS[d.getMonth()]} '${String(d.getFullYear()).slice(2)}` : `${MONTHS[d.getMonth()]} ${d.getDate()}` });
  }
  return out;
}

function Changes({ rows, color, fmt }) {
  return html`<div class="changes">
    ${rows.map(([label, delta, vals]) => html`
      <span class="p">${label}</span>
      <${MiniArea} values=${vals} color=${color} />
      <span>${delta == null ? '–' : fmt(delta)}</span>
      <span class="d"><${Icon} name=${delta != null && delta < -1e-9 ? 'trending_down' : 'trending_up'} size=${18} style=${`color:${color}`} />${delta == null ? '' : delta < -1e-9 ? 'Decrease' : 'Increase'}</span>`)}
  </div>`;
}
function Stat({ value, unit, title, text }) {
  return html`<div class="stat"><div class="box"><div><b>${value}</b><small>${unit}</small></div></div><div><h4>${title}</h4><p>${text}</p></div></div>`;
}
const PERIODS = [['3-day', 3, 'd3'], ['7-day', 7, 'd7'], ['14-day', 14, 'd14'], ['30-day', 30, 'd30'], ['90-day', 90, 'd90']];

// ------------------------------------------------------------------ Weight Trend
export function WeightTrend() {
  useStore();
  const [range, setRange] = useState('6M');
  const [gran, setGran] = useState('D');
  const [fit, setFit] = useState(true);
  const [scrub, setScrub] = useState(null);
  const [limit, setLimit] = useState(60);
  const trend = trendSeries();
  const weights = sortedWeights();
  const t = today();
  const first = trend.list.length ? trend.list[0].date : t;
  const dates = useMemo(() => rangeDates(range, first), [range, first, t]);
  const bks = useMemo(() => buckets(dates, gran), [dates, gran]);
  const scale = bks.map((b) => mean(b.dates.map((d) => (state.weights.has(d) ? wt(state.weights.get(d).lb) : null))));
  const tr = bks.map((b) => mean(b.dates.map((d) => (trend.map.has(d) ? wt(trend.map.get(d)) : null))));
  const trVals = dates.map((d) => trend.map.get(d)).filter((v) => v != null);
  const avg = mean(trVals), diff = trVals.length > 1 ? trVals[trVals.length - 1] - trVals[0] : null;
  const info = weightInfo();
  const goal = state.goals.find((g) => g.status === 'active');
  const series = [
    { values: scale, color: 'var(--weight-dark)', width: 1.7 },
    { values: tr, color: 'var(--weight)', width: 2.6, lead: gran === 'D' && dates.length ? (trend.map.has(addDays(dates[0], -1)) ? wt(trend.map.get(addDays(dates[0], -1))) : null) : null },
  ];
  if (!fit && goal && goal.goalLb != null) series.push({ values: bks.map(() => wt(goal.goalLb)), color: 'var(--goal)', width: 1 });
  const s = scrub != null ? bks[scrub] : null;
  const recent = weights.slice().reverse();

  return html`
    <${SubBar} title="Weight Trend" info=${[
      'Scale weight bounces around from day to day with water, salt, and food in your gut. The trend weight smooths those swings so you can see the real direction.',
      'The trend is an exponentially weighted average of your weigh-ins: each new weigh-in nudges it a little. On days you skip it eases towards your latest weigh-in, and the gap is filled in properly once you weigh in again.',
      'Weekly weight change, energy balance and the 30-day projection are all derived from how the trend has moved over the past three weeks.',
    ]} />
    <div class="detail-top">
      <div class="stats2">
        <div><div class="k">${s ? 'Scale' : 'Average'}</div><div class="v">${s ? (scale[scrub] != null ? scale[scrub].toFixed(1) : '–') : fmtWt(avg)}<small>${unitLabel()}</small></div></div>
        <div><div class="k">${s ? 'Trend' : 'Difference'}</div><div class="v">${s ? (tr[scrub] != null ? tr[scrub].toFixed(1) : '–') : diff == null ? '–' : signed(wt(diff), 1)}<small>${unitLabel()}</small></div></div>
        <button class="iconbtn big" aria-label="Toggle goal line" onClick=${() => setFit(!fit)}><${Icon} name="expand" size=${24} /></button>
        <div class="rng">${s ? fmtWeekdayMonthDay(s.key) : dates.length ? fmtRange(dates[0], dates[dates.length - 1]) : ''}</div>
      </div>
      <div class="chartwrap" key=${range + gran + fit}>
        <${LineChart} series=${series} n=${bks.length} xLabels=${xLabelsFor(bks, range)} fmtY=${(v) => String(Math.round(v * 10) / 10)} onScrub=${setScrub} tickCount=${6} />
      </div>
      <${RangeBar} range=${range} setRange=${setRange} gran=${gran} setGran=${setGran} />
    </div>
    <div class="legendbox">
      <span><svg width="22" height="12"><path d="M1,8 L7,10 L13,3 L21,1" fill="none" stroke="var(--weight-dark)" stroke-width="2" /></svg>Scale Weight</span>
      <span><svg width="22" height="12"><line x1="0" x2="22" y1="6" y2="6" stroke="var(--weight)" stroke-width="2" /><circle cx="11" cy="6" r="3.2" fill="var(--card)" stroke="var(--weight)" stroke-width="2" /></svg>Trend Weight</span>
    </div>
    <section class="section detail">
      <h2 class="h2">Insights & Data</h2>
      <div class="block">
        <h3>Weight Changes</h3>
        <${Changes} color="var(--weight)" fmt=${(d) => `${minus(wt(d), 1)} ${unitLabel()}`}
          rows=${PERIODS.map(([label, n, k]) => [label, info.changes[k], lastNDays(t, n).map((d) => trend.map.get(d) ?? null)])} />
      </div>
      <div class="block">
        <${Stat} value=${fmtWt(info.current)} unit=${unitLabel()} title="Current Weight" text="Our estimate of your true weight after smoothing out day-to-day fluctuations." />
        <${Stat} value=${info.weeklyRate == null ? '–' : minus(wt(info.weeklyRate), 2)} unit=${`${unitLabel()} per week`} title="Weekly Weight Change" text=${`Your typical weekly rate of weight ${info.weeklyRate > 0 ? 'gain' : 'loss'} over the past three weeks.`} />
        <${Stat} value=${info.energyBalancePerDay == null ? '–' : minus(info.energyBalancePerDay, 0)} unit="kcal per day" title=${info.energyBalancePerDay > 0 ? 'Energy Surplus' : 'Energy Deficit'} text=${`Our estimate of your average daily caloric ${info.energyBalancePerDay > 0 ? 'surplus' : 'deficit'}, based on your rate of weight ${info.weeklyRate > 0 ? 'gain' : 'loss'} over the past three weeks.`} />
        <${Stat} value=${fmtWt(info.projection30)} unit=${unitLabel()} title="30-Day Projection" text=${`Your projected weight in 30 days if your current rate of weight ${info.weeklyRate > 0 ? 'gain' : 'loss'} is maintained.`} />
      </div>
      <div class="pills" style="border:0;margin:0 0 4px">
        <button class="pillbtn" onClick=${() => openSheet(LogWeight, {})}><${Icon} name="add" size=${17} />Log weight</button>
      </div>
      ${byMonth(recent.slice(0, limit)).map(([mk, items]) => html`<div class="month-h">${fmtMonthYear(mk)}</div>
        <div class="rows big">${items.map((w) => { const tv = trend.map.get(w.date); return html`<button class="rowi" onClick=${() => openSheet(LogWeight, { date: w.date })}>
          <span><b>${fmtWt(w.lb)} ${unitLabel()}</b><small>${fmtWeekdayMonthDay(w.date)}</small></span>
          <span class="delta"><i class="ringdot" style="color:var(--weight)"></i>${tv != null ? `${fmtWt(tv)} trend` : ''}</span></button>`; })}</div>`)}
      ${recent.length > limit && html`<button class="btn block-btn" onClick=${() => setLimit(limit + 120)}>Show more</button>`}
      ${!recent.length && html`<div class="note">No weigh-ins yet. Tap “Log weight” to add your first one.</div>`}
    </section>`;
}

// ------------------------------------------------------------------ Expenditure
export function Expenditure() {
  useStore();
  const [range, setRange] = useState('1W');
  const [gran, setGran] = useState('D');
  const [scrub, setScrub] = useState(null);
  const [limit, setLimit] = useState(45);
  const exp = expenditureSeries();
  const t = today();
  const first = exp.list.length ? exp.list[0].date : t;
  const dates = useMemo(() => rangeDates(range, first), [range, first, t]);
  const bks = useMemo(() => buckets(dates, gran), [dates, gran]);
  const vals = bks.map((b) => mean(b.dates.map((d) => (exp.map.has(d) ? exp.map.get(d).value : null))));
  const band = bks.map((b) => { const lo = mean(b.dates.map((d) => (exp.map.has(d) ? exp.map.get(d).low : null))); const hi = mean(b.dates.map((d) => (exp.map.has(d) ? exp.map.get(d).high : null))); return lo == null ? null : { low: lo, high: hi }; });
  const dv = dates.map((d) => (exp.map.has(d) ? exp.map.get(d).value : null)).filter((v) => v != null);
  const avg = mean(dv), diff = dv.length > 1 ? Math.floor(dv[dv.length - 1]) - Math.floor(dv[0]) : null;
  const info = expInfo();
  const [wide, setWide] = useState(false);
  const prevDay = gran === 'D' && dates.length ? exp.map.get(addDays(dates[0], -1)) : null;
  const st = expStatus();
  const hold = expHoldText(st);
  const resumed = expResumedText(st);
  // A bucket is drawn as a "Holding" square when the estimate did not move on any of its days.
  const held = bks.map((b) => b.dates.length > 0 && b.dates.every((d) => exp.map.has(d) && !!exp.map.get(d).hold));
  const [syncing, setSyncing] = useState(false);
  const sync = async () => {
    setSyncing(true);
    try { toast(syncMessage(await syncNow()), 3200); } catch (e) {
      toast(e && e.message ? e.message : 'Sync failed', 4500);
      if (!isConnected()) nav('/settings');
    }
    setSyncing(false);
  };
  const list = exp.list.slice().reverse();
  const s = scrub != null ? bks[scrub] : null;

  return html`
    <${SubBar} title="Expenditure" info=${[
      'Expenditure is the number of calories you burn per day (your TDEE). It is estimated from your own data: what you ate and how your trend weight changed.',
      'If you eat 2,000 kcal a day and your trend weight is flat, you are burning about 2,000. If the trend is falling, you are burning more than you eat, by roughly 3,500 kcal per pound lost.',
      'The estimate moves slowly on purpose, so a single odd day does not swing your targets. The shaded flux range shows the uncertainty in the estimate.',
      'It needs both halves to move: at least three fully logged days in a week, and weigh-ins. A day is only settled once there is a weigh-in on or after it; until then the estimate holds (the square markers) and catches up when you next weigh in.',
      'After a stretch without logged food it holds until three days are logged again, and then moves in small steps at first: it trusts a week more the more of it is logged.',
    ]} />
    ${hold && html`<div class="holdwrap"><div class="holdbox" role="status">
      <h3><svg width="12" height="12" aria-hidden="true"><rect x="1.5" y="1.5" width="9" height="9" fill="none" stroke=${HOLD_COLOR} stroke-width="2" /></svg>${hold.title}</h3>
      <p>${hold.text}</p>
      <div class="pills">
        ${st.weighInDue && html`<button class="pillbtn" onClick=${() => openSheet(LogWeight, {})}><${Icon} name="add" size=${17} />Log weight</button>`}
        ${st.weighInDue && (isConnected()
          ? html`<button class="pillbtn" disabled=${syncing} onClick=${sync}><${Icon} name="refresh" size=${17} />${syncing ? 'Syncing…' : 'Sync Google Health'}</button>`
          : html`<button class="pillbtn" onClick=${() => nav('/settings')}><${Icon} name="settings" size=${17} />Connect Google Health</button>`)}
        ${st.foodShort && html`<button class="pillbtn" onClick=${() => nav('/log')}><${Icon} name="nutrition" size=${17} />Open food log</button>`}
        ${st.foodShort && st.imported && html`<button class="pillbtn" onClick=${() => nav('/import')}><${Icon} name="upload" size=${17} />Import newer export</button>`}
      </div>
    </div></div>`}
    ${resumed && html`<div class="holdwrap"><div class="holdbox calm" role="status">
      <h3><i class="ringdot" style="color:var(--exp)"></i>${resumed.title}</h3>
      <p>${resumed.text}</p>
    </div></div>`}
    <div class="detail-top">
      <div class="stats2">
        <div><div class="k">${s ? 'Expenditure' : 'Average'}</div><div class="v">${s ? f0(vals[scrub]) : f0(avg)}<small>kcal</small></div></div>
        <div><div class="k">${s ? 'Flux range' : 'Difference'}</div><div class="v">${s ? (band[scrub] ? `${r0(band[scrub].low)}–${r0(band[scrub].high)}` : '–') : diff == null ? '–' : signed(diff, 0)}<small>kcal</small></div></div>
        <button class="iconbtn big" aria-label="Zoom the chart out or in" onClick=${() => setWide(!wide)}><${Icon} name="expand" size=${24} /></button>
        <div class="rng">${s ? fmtWeekdayMonthDay(s.key) : dates.length ? fmtRange(dates[0], dates[dates.length - 1]) : ''}</div>
      </div>
      <div class="chartwrap" key=${range + gran + wide}>
        <${LineChart} series=${[{ values: vals, color: 'var(--exp)', width: 2, dots: bks.length <= 31, squares: held, lead: prevDay ? prevDay.value : null, leadSquare: !!(prevDay && prevDay.hold) }]} band=${band} bandLead=${prevDay} bandColor="var(--exp-band)" n=${bks.length} expand=${wide ? 1.2 : 0}
          xLabels=${xLabelsFor(bks, range)} fmtY=${(v) => String(Math.round(v))} onScrub=${setScrub} />
      </div>
      <${RangeBar} range=${range} setRange=${setRange} gran=${gran} setGran=${setGran} />
    </div>
    <div class="legendbox">
      <span><svg width="20" height="14"><path d="M0,14 L5,3 L10,9 L15,2 L20,14Z" fill="var(--exp)" opacity="0.75" /></svg>Flux Range</span>
      <span><svg width="22" height="12"><line x1="0" x2="22" y1="6" y2="6" stroke="var(--exp)" stroke-width="2" /><circle cx="11" cy="6" r="3.2" fill="var(--card)" stroke="var(--exp)" stroke-width="2" /></svg>Expenditure</span>
      <span><svg width="12" height="12"><rect x="1.5" y="1.5" width="9" height="9" fill="none" stroke=${HOLD_COLOR} stroke-width="2" /></svg>Holding</span>
    </div>
    <section class="section detail">
      <h2 class="h2">Insights & Data</h2>
      <div class="block">
        <h3>Expenditure Changes</h3>
        <${Changes} color="var(--exp)" fmt=${(d) => `${minus(d, 0)} kcal`}
          rows=${PERIODS.map(([label, n, k]) => [label, info.changes[k], lastNDays(t, n).map((d) => (exp.map.has(d) ? exp.map.get(d).value : null))])} />
      </div>
      <div class="block">
        <${Stat} value=${f0(info.current)} unit="kcal" title="Current Expenditure" text="The latest estimate of your daily energy expenditure based on your weight trend and nutrition data." />
        <${Stat} value=${hold ? 'Holding' : 'Updating'} unit="" title="Current Strategy" text=${hold ? `${hold.title}. ${st.weighInDue && st.foodShort ? 'The estimate is held steady until it has a weigh-in and enough logged days.' : st.weighInDue ? 'The estimate is held steady until your next weigh-in, then brought up to date.' : 'The estimate is held steady until enough days are logged.'}` : resumed ? `${resumed.title}, after a hold for too few logged days. The app is analyzing your weight and nutrition data again to update your expenditure estimate.` : 'The app is actively analyzing your weight and nutrition data to update your expenditure estimate.'} />
      </div>
      ${byMonth(list.slice(0, limit)).map(([mk, items]) => html`<div class="month-h">${fmtMonthYear(mk)}</div>
        <div class="rows big">${items.map((x) => {
          const prev = exp.map.get(addDays(x.date, -1));
          const d = prev ? Math.floor(x.value) - Math.floor(prev.value) : null;
          return html`<div class="rowi">
            <span><b>${f0(x.value)} kcal</b><small>${fmtWeekdayMonthDay(x.date)}</small></span>
            ${x.hold
              ? html`<span class="delta"><i class="holddot"></i>${x.hold === 'weight' ? 'Holding · no weigh-in' : `Holding · ${x.logged} of ${st.window} logged`}</span>`
              : html`<span class="delta"><i class="ringdot" style="color:var(--exp)"></i>${d == null ? '' : `${d >= 0 ? '+' : '−'}${Math.abs(d)} kcal`}</span>`}</div>`;
        })}</div>`)}
      ${list.length > limit && html`<button class="btn block-btn" onClick=${() => setLimit(limit + 90)}>Show more</button>`}
      ${!list.length && html`<div class="note">Your expenditure estimate appears once you have logged food and weight.</div>`}
    </section>`;
}
export { r1 };
