import { html, Icon, useStore, useState, useRef, nav, openSheet, r0, wt, fmtWt, unitLabel, cls } from './h.js';
import { Sparkline, BarLine, MacroStack, ProgressBar } from './charts.js';
import { state, totalsOn, targetsOn, trendSeries, expenditureSeries, currentTrend, currentExpenditure, updateSettings, checkinStatus } from '../lib/store.js';
import { today, weekStart, addDays, range, WD1_MON, lastNDays } from '../lib/dates.js';
import { energyBalance, goalInfo, habit, macroDays, expStatus, expHoldText, expResumedText } from '../lib/insights.js';
import { DashboardOptions } from './dialogs.js';
import { openCheckIn } from './strategy.js';

const ROWS = [['kcal', 'calories', 'var(--cal)', null], ['protein', 'protein', 'var(--protein)', 'P'], ['fat', 'fat', 'var(--fat)', 'F'], ['carbs', 'carbs', 'var(--carbs)', 'C']];

function WeeklyNutrition({ setPage }) {
  const t = today();
  const [sel, setSel] = useState(t);
  const ref = useRef(null);
  const mode = state.settings.nutritionMode;
  const week = range(weekStart(t), addDays(weekStart(t), 6));
  const selTot = totalsOn(sel).n, selTgt = targetsOn(sel);
  const remaining = mode === 'remaining';
  const onScroll = () => { const el = ref.current; if (el) setPage(Math.round(el.scrollLeft / el.clientWidth)); };
  const weekTot = week.reduce((a, d) => { const n = totalsOn(d).n; for (const [k] of ROWS) a[k] = (a[k] || 0) + (n[k] || 0); return a; }, {});
  const weekTgt = week.reduce((a, d) => { const g = targetsOn(d); if (g) for (const [k, tk] of ROWS) a[k] = (a[k] || 0) + g[tk]; return a; }, {});
  const upto = week.filter((d) => d <= t);
  const loggedDays = upto.filter((d) => totalsOn(d).logged).length || 1;

  return html`<div class="wn">
    <h2 class="h2">Weekly Nutrition</h2>
    <div class="wn-pages" ref=${ref} onScroll=${onScroll}>
      <div class="wn-page">
        <div class="wn-grid">
          <div class="wn-days">
            ${[1, 2, 3].map((i) => html`<div class="wn-rowline" style=${`top:${i * 56}px`}></div>`)}
            ${week.map((d, i) => {
              const tot = totalsOn(d), tg = targetsOn(d);
              return html`<button class=${cls('wn-col', d === sel && 'sel')} onClick=${() => setSel(d)} aria-label=${d}>
                ${ROWS.map(([k, tk, color]) => {
                  const target = tg ? tg[tk] : 0;
                  const v = tot.n[k] || 0;
                  const shown = remaining ? Math.max(0, target - v) : v;
                  const f = target > 0 ? Math.min(1.5, shown / target) / 1.5 : 0;
                  const hit = target > 0 && shown >= target * 0.985;
                  return html`<div class="wn-cell">
                    ${d <= t && shown > 0 && html`<div class="wn-bar" style=${`height:${f * 100}%;background:${color}`}></div>`}
                    <div class=${cls('wn-tick', hit && 'hit')} style="bottom:calc(66.67% - 1px)"></div>
                  </div>`;
                })}
                <span class="wn-dl">${WD1_MON[i]}</span>
              </button>`;
            })}
          </div>
          <div class="wn-vals">
            ${ROWS.map(([k, tk, , letter]) => {
              const target = selTgt ? selTgt[tk] : null;
              const v = selTot[k] || 0;
              const shown = remaining && target != null ? target - v : v;
              return html`<div class="wn-val">
                <b>${r0(shown)}${letter ? ' ' + letter : html`<${Icon} name="local_fire_department" fill size=${17} />`}</b>
                <span>${target != null ? (remaining ? 'left of ' : 'of ') + r0(target) : ''}</span>
              </div>`;
            })}
          </div>
        </div>
      </div>
      <div class="wn-page">
        <div class="today-rows">
          ${ROWS.map(([k, tk, color, letter]) => {
            const target = selTgt ? selTgt[tk] : 0; const v = selTot[k] || 0;
            return html`<div class="today-row">
              <div class="lbl"><b>${letter ? { P: 'Protein', F: 'Fat', C: 'Carbs' }[letter] : 'Calories'}</b><span>${r0(v)} / ${r0(target)} ${letter ? 'g' : 'kcal'}</span></div>
              <${ProgressBar} value=${v} max=${target || 1} color=${color} height=${7} />
            </div>`;
          })}
        </div>
      </div>
      <div class="wn-page">
        <div class="today-rows">
          ${ROWS.map(([k, , color, letter]) => html`<div class="today-row">
              <div class="lbl"><b>${letter ? { P: 'Protein', F: 'Fat', C: 'Carbs' }[letter] : 'Calories'} · week</b><span>${r0(weekTot[k])} / ${r0(weekTgt[k])} ${letter ? 'g' : 'kcal'} · avg ${r0((weekTot[k] || 0) / loggedDays)}</span></div>
              <${ProgressBar} value=${weekTot[k] || 0} max=${weekTgt[k] || 1} color=${color} height=${7} />
            </div>`)}
        </div>
      </div>
    </div>
    <div class="center"><div class="seg" role="tablist">
      <button class=${cls(!remaining && 'on')} onClick=${() => updateSettings({ nutritionMode: 'consumed' })}>Consumed</button>
      <button class=${cls(remaining && 'on')} onClick=${() => updateSettings({ nutritionMode: 'remaining' })}>Remaining</button>
    </div></div>
  </div>`;
}

function Card({ title, sub, to, value, unit, children, flag }) {
  return html`<button class="card" onClick=${() => nav(to)}>
    <h3>${title}</h3><div class=${cls('sub', flag && 'flag')}>${flag || sub}</div>
    <div class="viz">${children}</div>
    <div class="foot"><span><b>${value}</b><small>${unit}</small></span><${Icon} name="chevron_right" size=${20} /></div>
  </button>`;
}

export function Dashboard() {
  useStore();
  const [page, setPage] = useState(0);
  const t = today();
  const days7 = lastNDays(t, 7);
  const exp = expenditureSeries(), trend = trendSeries();
  const exp7 = days7.map((d) => exp.map.get(d) || null);
  const eb = energyBalance(7);
  const gi = goalInfo();
  const hw = habit('weigh'), hf = habit('food');
  const md = macroDays(7);
  const tot = totalsOn(t).n, tgt = targetsOn(t);
  const ci = checkinStatus();
  const bal = eb.avg;
  const est = expStatus();
  const hold = expHoldText(est), resumed = expResumedText(est);

  return html`
    <div class="top">
      <div class="titlebar">
        <h1 class="h-title">Dashboard</h1>
        <div class="h-actions"><button class="iconbtn" aria-label="Dashboard options" onClick=${() => openSheet(DashboardOptions)}><${Icon} name="tune" size=${20} /></button></div>
      </div>
      <${WeeklyNutrition} setPage=${setPage} />
    </div>
    <div class="dots">${[0, 1, 2].map((i) => html`<i class=${cls(page === i && 'on')}></i>`)}</div>
    ${ci.due && state.programs.length > 0 && html`<div class="banner"><div class="grow"><b>Weekly check-in is ready.</b><br />Update your calorie and macro targets from this week's data.</div><button class="btn primary" onClick=${openCheckIn}>Check in</button></div>`}

    <section class="section">
      <h2 class="h2">Insights & Analytics</h2>
      <div class="grid2">
        <${Card} title="Expenditure" sub=${resumed ? resumed.tag : 'Last 7 Days'} flag=${hold && hold.tag} to="/expenditure" value=${currentExpenditure() == null ? '–' : Math.floor(currentExpenditure())} unit="kcal">
          <${Sparkline} values=${exp7.map((x) => (x ? x.value : null))} band=${exp7.every(Boolean) ? exp7 : null} squares=${exp7.map((x) => !!(x && x.hold))} color="var(--exp)" bandColor="var(--exp-band)" />
        <//>
        <${Card} title="Weight Trend" sub="Last 7 Days" to="/weight-trend" value=${fmtWt(currentTrend())} unit=${unitLabel()}>
          <${Sparkline} values=${days7.map((d) => (trend.map.has(d) ? Math.round(wt(trend.map.get(d)) * 10) / 10 : null))} color="var(--weight)" />
        <//>
        <${Card} title="Energy Balance" sub="Last 7 Days" to="/energy-balance" value=${bal == null ? '–' : r0(Math.abs(bal))} unit=${bal == null ? '' : bal <= 0 ? 'kcal deficit' : 'kcal surplus'}>
          <${BarLine} bars=${eb.list.map((d) => d.intake)} line=${eb.list.map((d) => d.exp)} barColor="var(--cal)" lineColor="var(--exp)" height=${50} />
        <//>
        <${Card} title="Goal Progress" sub=${gi ? `Last ${gi.elapsedDays} Days` : 'No goal set'} to="/goal-progress" value=${gi ? r0(gi.fraction * 100) : '–'} unit="%">
          <${ProgressBar} value=${gi ? gi.fraction : 0} max=${1} color="var(--goal)" height=${18} />
        <//>
      </div>
    </section>

    <section class="section" style="padding-top:41px">
      <h2 class="h2">Habits</h2>
      <div class="grid2">
        <${Card} title="Weigh-In" sub="Last 30 Days" to="/habit/weigh" value=${`${hw.week}/7`} unit="this week">
          <div class="habit">${hw.days.map((d) => html`<i style=${d.done ? 'background:var(--carbs)' : ''}></i>`)}</div>
        <//>
        <${Card} title="Food Logging" sub="Last 30 Days" to="/habit/food" value=${`${hf.week}/7`} unit="this week">
          <div class="habit">${hf.days.map((d) => html`<i style=${d.done ? 'background:var(--cal)' : ''}></i>`)}</div>
        <//>
      </div>
    </section>

    <section class="section" style="padding-top:42px">
      <div class="section-head"><h2 class="h2">Nutrition</h2><button class="link" onClick=${() => nav('/nutrition')}>See All</button></div>
      <div class="grid2">
        <${Card} title="Macros" sub="Last 7 Days" to="/nutrient/macros" value=${r0(tot.kcal || 0)} unit="kcal">
          <${MacroStack} days=${md} height=${50} />
        <//>
        <${Card} title="Calories" sub="Today" to="/nutrient/kcal" value=${r0(tot.kcal || 0)} unit="kcal">
          <${ProgressBar} value=${tot.kcal || 0} max=${tgt ? tgt.calories * 1.25 : 2000} marker=${0.8} color="var(--cal)" height=${14} />
        <//>
      </div>
    </section>`;
}
