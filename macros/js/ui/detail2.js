// Secondary detail screens: Energy Balance, Goal Progress, Habits, Nutrition overview, single nutrient.

import { html, Icon, useStore, useState, useMemo, nav, r0, fmtWt, wt, unitLabel, signed, minus, cls } from './h.js';
import { LineChart, BarLine, MacroStack, ProgressBar } from './charts.js';
import { state, trendSeries, totalsByDate, totalsOn, targetsOn, expenditureOn, entriesOn, activeGoal } from '../lib/store.js';
import { today, addDays, parse, fmtFull, fmtWeekdayMonthDay, lastNDays, range as dateRange, weekStart, WD1_MON, diffDays, fmtRange, MONTHS } from '../lib/dates.js';
import { NUTRIENTS, NUTRIENT, GROUPS } from '../lib/nutrients.js';
import { goalInfo, habit } from '../lib/insights.js';
import { SubBar, RangeBar, rangeDates, buckets, xLabelsFor } from './detail.js';
import { fmtNut } from './foodsearch.js';

const mean = (xs) => { const v = xs.filter((x) => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
const firstLogDate = () => { let d = null; for (const k of totalsByDate().keys()) if (!d || k < d) d = k; return d || today(); };
const barLabels = (bks, label) => { const xs = xLabelsFor(bks, label); const out = bks.map(() => ''); for (const x of xs) out[x.i] = x.text; return out; };

// ---------------------------------------------------------------- Energy Balance
export function EnergyBalance() {
  useStore();
  const [range, setRange] = useState('1W');
  const [gran, setGran] = useState('D');
  const t = today();
  const dates = useMemo(() => rangeDates(range, firstLogDate()), [range, t]);
  const bks = useMemo(() => buckets(dates, gran), [dates, gran]);
  const totals = totalsByDate();
  const intake = bks.map((b) => mean(b.dates.map((d) => (totals.has(d) ? totals.get(d).n.kcal || 0 : null))));
  const exp = bks.map((b) => mean(b.dates.map((d) => expenditureOn(d))));
  const days = dates.map((d) => ({ date: d, intake: totals.has(d) ? totals.get(d).n.kcal || 0 : null, exp: expenditureOn(d) }));
  const logged = days.filter((d) => d.intake != null && d.exp != null);
  const bal = logged.length ? mean(logged.map((d) => d.intake - d.exp)) : null;
  const avgIn = mean(logged.map((d) => d.intake));
  return html`
    <${SubBar} title="Energy Balance" info=${[
      'Energy balance is what you ate minus what you burned. A negative balance (deficit) means weight loss over time; a positive balance (surplus) means gain.',
      'Bars show calories eaten each day; the dotted line is your expenditure estimate. Days with nothing logged are left out of the average.',
    ]} />
    <div class="detail-top">
      <div class="stats2">
        <div><div class="k">Average ${bal != null && bal > 0 ? 'surplus' : 'deficit'}</div><div class="v">${bal == null ? '–' : r0(Math.abs(bal))}<small>kcal</small></div></div>
        <div><div class="k">Average intake</div><div class="v">${r0(avgIn)}<small>kcal</small></div></div><span></span>
        <div class="rng">${dates.length ? fmtRange(dates[0], dates[dates.length - 1]) : ''}</div>
      </div>
      <${BarLine} bars=${intake} line=${exp} barColor="var(--cal)" lineColor="var(--exp)" height=${250} gap=${bks.length > 60 ? 0.05 : 0.3} labels=${barLabels(bks, range)} />
      <${RangeBar} range=${range} setRange=${setRange} gran=${gran} setGran=${setGran} />
    </div>
    <div class="legendbox">
      <span><svg width="12" height="12"><rect width="12" height="12" fill="var(--cal)" /></svg>Intake</span>
      <span><svg width="22" height="12"><line x1="0" x2="22" y1="6" y2="6" stroke="var(--exp)" stroke-width="2" stroke-dasharray="2 4" stroke-linecap="round" /></svg>Expenditure</span>
    </div>
    <section class="section"><h2 class="h2">Daily Balance</h2>
      <div class="rows">${days.slice().reverse().slice(0, 120).map((d) => html`<button class="rowi" onClick=${() => nav('/log/' + d.date)}>
        <span><b>${d.intake == null ? 'Not logged' : `${r0(d.intake)} kcal eaten`}</b><small>${fmtWeekdayMonthDay(d.date)} · burned ${r0(d.exp)}</small></span>
        <span class="delta">${d.intake == null || d.exp == null ? '' : `${signed(d.intake - d.exp, 0)} kcal`}</span></button>`)}</div>
    </section>`;
}

// ---------------------------------------------------------------- Goal Progress
export function GoalProgress() {
  useStore();
  const gi = goalInfo();
  const g = activeGoal();
  const trend = trendSeries();
  const t = today();
  if (!g || !gi) {
    return html`<${SubBar} title="Goal Progress" /><section class="section"><div class="note">No active goal. Set one on the Strategy tab to track your progress here.</div>
      <button class="btn primary block-btn" onClick=${() => nav('/strategy')}>Go to Strategy</button></section>`;
  }
  const dates = dateRange(g.startDate, t);
  const vals = dates.map((d) => (trend.map.has(d) ? wt(trend.map.get(d)) : null));
  const bks = dates.map((d) => ({ key: d, dates: [d] }));
  const cur = trend.list.length ? trend.list[trend.list.length - 1].value : null;
  const startTrend = trend.map.get(g.startDate) ?? g.startLb;
  const changed = cur != null && startTrend != null ? cur - startTrend : null;
  const remaining = cur != null && g.goalLb != null ? g.goalLb - cur : null;
  const series = [{ values: vals, color: 'var(--weight)', width: 2.2 }];
  if (g.goalLb != null && g.type !== 'maintain') series.push({ values: dates.map(() => wt(g.goalLb)), color: 'var(--goal)', width: 1.4 });
  return html`
    <${SubBar} title="Goal Progress" info=${[
      'Progress compares the time you have spent on this goal with the time still needed to reach your goal weight at your chosen rate.',
      'So 70 % means: of the whole journey (days so far plus projected days remaining from your current trend weight), 70 % is behind you.',
    ]} />
    <div class="detail-top">
      <div class="stats2">
        <div><div class="k">Progress</div><div class="v">${r0(gi.fraction * 100)}<small>%</small></div></div>
        <div><div class="k">Days on goal</div><div class="v">${gi.elapsedDays}<small>days</small></div></div><span></span>
        <div class="rng">${fmtRange(g.startDate, t)}</div>
      </div>
      <div style="padding:6px 0 14px"><${ProgressBar} value=${gi.fraction} max=${1} color="var(--goal)" height=${14} /></div>
      <div style="margin:0 calc(-1 * var(--pad)) 0 0">
        <${LineChart} series=${series} n=${dates.length} xLabels=${xLabelsFor(bks, 'goal')} fmtY=${(v) => String(Math.round(v * 10) / 10)} height=${260} />
      </div>
    </div>
    <div class="legendbox">
      <span><svg width="22" height="12"><line x1="0" x2="22" y1="6" y2="6" stroke="var(--weight)" stroke-width="2" /></svg>Trend Weight</span>
      <span><svg width="22" height="12"><line x1="0" x2="22" y1="6" y2="6" stroke="var(--goal)" stroke-width="2" /></svg>Goal Weight</span>
    </div>
    <section class="section"><h2 class="h2">Details</h2>
      <div class="note">
        <div class="kv"><span>Started</span><span>${fmtFull(g.startDate)} at ${fmtWt(startTrend)} ${unitLabel()}</span></div>
        <div class="kv"><span>Current trend weight</span><span>${fmtWt(cur)} ${unitLabel()}</span></div>
        <div class="kv"><span>Goal weight</span><span>${fmtWt(g.goalLb)} ${unitLabel()}</span></div>
        <div class="kv"><span>Change so far</span><span>${changed == null ? '–' : `${signed(wt(changed), 1)} ${unitLabel()}`}</span></div>
        <div class="kv"><span>Still to go</span><span>${remaining == null ? '–' : `${minus(wt(remaining), 1)} ${unitLabel()}`}</span></div>
        <div class="kv"><span>Goal rate</span><span>${g.type === 'maintain' ? 'Maintain' : `${minus(wt(g.type === 'lose' ? -gi.rateLb : gi.rateLb), 2)} ${unitLabel()} / week (${g.ratePct}%)`}</span></div>
        <div class="kv"><span>Projected finish at goal rate</span><span>${gi.etaDate ? fmtFull(gi.etaDate) : '–'}${gi.remainingDays != null ? ` (${Math.round(gi.remainingDays)} days)` : ''}</span></div>
      </div>
    </section>`;
}

// ---------------------------------------------------------------- Habits
export function HabitDetail({ kind }) {
  useStore();
  const k = kind === 'weigh' ? 'weigh' : 'food';
  const color = k === 'weigh' ? 'var(--carbs)' : 'var(--cal)';
  const t = today();
  const has = k === 'weigh' ? (d) => state.weights.has(d) : (d) => totalsByDate().has(d);
  const start = addDays(weekStart(t), -7 * 25);
  const weeks = [];
  for (let w = 0; w < 26; w++) weeks.push(dateRange(addDays(start, w * 7), addDays(start, w * 7 + 6)));
  let streak = 0;
  for (let d = has(t) ? t : addDays(t, -1); has(d); d = addDays(d, -1)) streak++;
  const h30 = habit(k, 30), h90 = habit(k, 90);
  const c30 = h30.days.filter((d) => d.done).length, c90 = h90.days.filter((d) => d.done).length;
  let total = 0, firstD = null;
  if (k === 'weigh') { total = state.weights.size; for (const d of state.weights.keys()) if (!firstD || d < firstD) firstD = d; } else { total = totalsByDate().size; for (const d of totalsByDate().keys()) if (!firstD || d < firstD) firstD = d; }
  return html`
    <${SubBar} title=${k === 'weigh' ? 'Weigh-In' : 'Food Logging'} />
    <div class="detail-top">
      <div class="stats2">
        <div><div class="k">This week</div><div class="v">${h30.week}/7</div></div>
        <div><div class="k">Current streak</div><div class="v">${streak}<small>days</small></div></div><span></span>
        <div class="rng">Last 26 weeks</div>
      </div>
      <div style="display:grid;grid-template-columns:18px repeat(26,1fr);gap:3px;margin-top:10px;align-items:center">
        ${[0, 1, 2, 3, 4, 5, 6].map((r) => html`<span class="muted" style="font-size:10px">${WD1_MON[r]}</span>
          ${weeks.map((wk) => { const d = wk[r]; return html`<i title=${d} style=${`aspect-ratio:1;border-radius:2px;background:${d > t ? 'transparent' : has(d) ? color : '#2f2f2f'}`}></i>`; })}`)}
      </div>
    </div>
    <section class="section"><h2 class="h2">Consistency</h2>
      <div class="note">
        <div class="kv"><span>Last 30 days</span><span>${c30}/30 (${r0((c30 / 30) * 100)}%)</span></div>
        <div class="kv"><span>Last 90 days</span><span>${c90}/90 (${r0((c90 / 90) * 100)}%)</span></div>
        <div class="kv"><span>All time</span><span>${total} days${firstD ? ` since ${fmtFull(firstD)}` : ''}</span></div>
      </div>
      <button class="btn block-btn" onClick=${() => nav(k === 'weigh' ? '/weights' : '/log')}>${k === 'weigh' ? 'All weigh-ins' : 'Open food log'}</button>
    </section>`;
}

// ---------------------------------------------------------------- Nutrition overview
function targetFor(id, date) {
  const tg = targetsOn(date);
  if (tg) { if (id === 'kcal') return tg.calories; if (id === 'protein' || id === 'fat' || id === 'carbs') return tg[id]; }
  return NUTRIENT[id] ? NUTRIENT[id].dv : null;
}
export function NutritionOverview() {
  useStore();
  const [span, setSpan] = useState(1);
  const t = today();
  const days = lastNDays(t, span).filter((d) => totalsByDate().has(d));
  const avg = {};
  for (const def of NUTRIENTS) { const v = mean(days.map((d) => totalsOn(d).n[def.id] ?? (span === 1 ? null : 0))); if (v != null) avg[def.id] = v; }
  return html`
    <${SubBar} title="Nutrition" info=${['Totals for every nutrient the food database provides. Macro targets come from your program; other targets are general daily reference values and are only a rough guide.', 'Many branded foods list only the nutrients on their label, so micronutrient totals are usually under-counted.']} />
    <div class="detail-top"><div class="center"><div class="seg" style="margin:6px 0 2px">
      ${[[1, 'Today'], [7, '7-day avg'], [30, '30-day avg']].map(([n, l]) => html`<button class=${cls(span === n && 'on')} onClick=${() => setSpan(n)}>${l}</button>`)}
    </div></div></div>
    ${GROUPS.map(([gid, glabel]) => {
      const rows = NUTRIENTS.filter((d) => d.group === gid && (avg[d.id] != null || gid === 'macro' && d.id !== 'alcohol'));
      if (!rows.length) return null;
      return html`<section class="section"><h2 class="h2">${glabel}</h2><div class="rows">
        ${rows.map((d) => { const v = avg[d.id] || 0; const tg = targetFor(d.id, t); return html`<button class="nutrow" style="width:100%;text-align:left" onClick=${() => nav('/nutrient/' + d.id)}>
          <span>${d.label}</span><span>${fmtNut(v)}${tg ? ` / ${fmtNut(tg)}` : ''} ${d.unit}</span>
          ${tg ? html`<${ProgressBar} value=${v} max=${tg} color=${{ kcal: 'var(--cal)', protein: 'var(--protein)', fat: 'var(--fat)', carbs: 'var(--carbs)' }[d.id] || '#8a8a8a'} />` : null}
        </button>`; })}
      </div></section>`;
    })}`;
}

// ---------------------------------------------------------------- single nutrient / macros
export function NutrientDetail({ id }) {
  useStore();
  const [range, setRange] = useState('1W');
  const [gran, setGran] = useState('D');
  const t = today();
  const isMacros = id === 'macros';
  const def = isMacros ? { id: 'kcal', label: 'Macros', unit: 'kcal' } : NUTRIENT[id] || NUTRIENT.kcal;
  const dates = useMemo(() => rangeDates(range, firstLogDate()), [range, t]);
  const bks = useMemo(() => buckets(dates, gran), [dates, gran]);
  const totals = totalsByDate();
  const val = (d, k) => (totals.has(d) ? totals.get(d).n[k] || 0 : null);
  const vals = bks.map((b) => mean(b.dates.map((d) => val(d, def.id))));
  const tline = bks.map((b) => mean(b.dates.map((d) => targetFor(def.id, d))));
  const logged = dates.filter((d) => totals.has(d));
  const avg = mean(logged.map((d) => val(d, def.id)));
  const color = { kcal: 'var(--cal)', protein: 'var(--protein)', fat: 'var(--fat)', carbs: 'var(--carbs)' }[def.id] || '#9a9a9a';
  const macroDays = bks.map((b) => { const ds = b.dates.filter((d) => totals.has(d)); return ds.length ? { protein: mean(ds.map((d) => val(d, 'protein'))), fat: mean(ds.map((d) => val(d, 'fat'))), carbs: mean(ds.map((d) => val(d, 'carbs'))) } : null; });
  const mAvg = { protein: mean(logged.map((d) => val(d, 'protein'))), fat: mean(logged.map((d) => val(d, 'fat'))), carbs: mean(logged.map((d) => val(d, 'carbs'))) };
  // top contributing foods across the range
  const top = useMemo(() => {
    const m = new Map();
    for (const d of dates) for (const e of entriesOn(d)) { const v = e.n[def.id]; if (v) m.set(e.name, (m.get(e.name) || 0) + v); }
    return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10);
  }, [dates, def.id, state.entries.size]);
  const sumTop = top.reduce((s, x) => s + x[1], 0) || 1;
  return html`
    <${SubBar} title=${def.label} />
    <div class="detail-top">
      <div class="stats2">
        <div><div class="k">Daily average</div><div class="v">${isMacros ? r0(avg) : fmtNut(avg)}<small>${def.unit}</small></div></div>
        <div><div class="k">${isMacros ? 'P / F / C' : 'Days logged'}</div><div class="v" style=${isMacros ? 'font-size:17px;margin-top:10px' : ''}>${isMacros ? `${r0(mAvg.protein)} / ${r0(mAvg.fat)} / ${r0(mAvg.carbs)}` : logged.length}<small>${isMacros ? 'g' : `of ${dates.length}`}</small></div></div><span></span>
        <div class="rng">${dates.length ? fmtRange(dates[0], dates[dates.length - 1]) : ''}</div>
      </div>
      ${isMacros ? html`<${MacroStack} days=${macroDays} height=${250} gap=${bks.length > 60 ? 0.05 : 0.3} labels=${barLabels(bks, range)} />`
        : html`<${BarLine} bars=${vals} line=${tline.some((v) => v != null) ? tline : null} barColor=${color} lineColor="#fff" height=${250} gap=${bks.length > 60 ? 0.05 : 0.3} labels=${barLabels(bks, range)} />`}
      <${RangeBar} range=${range} setRange=${setRange} gran=${gran} setGran=${setGran} />
    </div>
    ${isMacros && html`<div class="legendbox">${[['Protein', 'var(--protein)'], ['Fat', 'var(--fat)'], ['Carbs', 'var(--carbs)']].map(([l, c]) => html`<span><svg width="12" height="12"><rect width="12" height="12" fill=${c} /></svg>${l}</span>`)}</div>`}
    <section class="section"><h2 class="h2">Top Sources</h2>
      ${top.length ? html`<div class="rows">${top.map(([name, v]) => html`<div class="nutrow"><span>${name}</span><span>${fmtNut(v)} ${def.unit}</span><${ProgressBar} value=${v} max=${sumTop} color=${color} /></div>`)}</div>` : html`<div class="note">Nothing logged in this period.</div>`}
    </section>
    <section class="section"><h2 class="h2">By Day</h2>
      <div class="rows">${dates.slice().reverse().slice(0, 90).map((d) => html`<button class="rowi" onClick=${() => nav('/log/' + d)}>
        <span><b>${val(d, def.id) == null ? 'Not logged' : `${fmtNut(val(d, def.id))} ${def.unit}`}</b><small>${fmtWeekdayMonthDay(d)}</small></span>
        <span class="delta">${targetFor(def.id, d) && val(d, def.id) != null ? `${r0((val(d, def.id) / targetFor(def.id, d)) * 100)}% of ${fmtNut(targetFor(def.id, d))}` : ''}</span></button>`)}</div>
    </section>`;
}
export { parse, diffDays, MONTHS, Icon };
