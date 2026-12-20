import { html, Icon, useStore, useState, openSheet, nav, toast, confirmDialog, r0, r1, fmtWt, wt, toLb, unitLabel, minus, cls } from './h.js';
import { Ring } from './charts.js';
import { state, currentProgram, activeGoal, checkinStatus, currentExpenditure, currentTrend, sortedWeights, saveProgram, saveGoal, deleteGoal, totalsByDate, trendOn, newId } from '../lib/store.js';
import { today, addDays, fmtMonthDay, fmtFull, WD1_MON, lastNDays, diffDays, WEEKDAYS } from '../lib/dates.js';
import { computeProgram } from '../lib/algo/program.js';
import { goalInfo, goalRateLb, expStatus, expHoldText } from '../lib/insights.js';

const GOAL_TITLE = { lose: 'Weight Loss Goal', gain: 'Weight Gain Goal', maintain: 'Maintenance Goal' };

/** Targets the coach would set right now. */
export function proposeProgram(goal = activeGoal()) {
  const now = currentExpenditure(), trend = currentTrend();
  if (now == null || trend == null) return null;
  const p = state.settings.profile;
  // Targets are based on the latest scale weight (falling back to the trend) ...
  const ws = sortedWeights();
  const w = ws.length ? ws[ws.length - 1].lb : trend;
  // ... and on an expenditure figure that only moves in steps of 10 kcal between check-ins,
  // so small day-to-day drift does not reshuffle the targets every week.
  const prev = currentProgram();
  const exp = prev && prev.type !== 'manual' && prev.expenditure > 0 ? prev.expenditure + Math.round((now - prev.expenditure) / 10) * 10 : Math.floor(now);
  const rate = goal ? goalRateLb(goal, w) : 0;
  return {
    ...computeProgram({ expenditure: exp, weightLb: w, goalType: goal ? goal.type : 'maintain', rateLbPerWeek: Math.abs(rate), heightCm: p.heightCm, sex: p.sex }),
    expenditure: Math.round(exp), weightLb: Math.round(w * 10) / 10,
  };
}
function programFrom(t, type = 'coached') {
  const day = { calories: t.calories, protein: t.protein, fat: t.fat, carbs: t.carbs };
  return { id: newId('p'), startDate: today(), type, days: Array.from({ length: 7 }, () => ({ ...day })), expenditure: t.expenditure, weightLb: t.weightLb, mode: 'Dynamic', src: 'app' };
}

export function openCheckIn() { openSheet(CheckIn); }

function CheckIn({ close }) {
  const t = today();
  const prog = currentProgram();
  const totals = totalsByDate();
  const week = lastNDays(addDays(t, -1), 7);
  const logged = week.filter((d) => totals.has(d));
  const avg = logged.length ? logged.reduce((s, d) => s + (totals.get(d).n.kcal || 0), 0) / logged.length : null;
  const dW = trendOn(t) != null && trendOn(addDays(t, -7)) != null ? trendOn(t) - trendOn(addDays(t, -7)) : null;
  const next = proposeProgram();
  const cur = prog ? prog.days[0] : null;
  const manual = prog && prog.type === 'manual';
  const est = expStatus();
  const hold = expHoldText(est);
  const Row = ({ k, a, b }) => html`<div class="kv"><span>${k}</span><span>${a}${b != null ? html` → <b>${b}</b>` : ''}</span></div>`;
  return html`<div>
    <div class="sheet-head"><h2>Weekly check-in</h2><button class="iconbtn" onClick=${close} aria-label="Close"><${Icon} name="close" size=${20} /></button></div>
    <div class="note">
      <${Row} k="Days logged (last 7)" a=${`${logged.length}/7`} />
      <${Row} k="Average intake" a=${avg == null ? '–' : `${r0(avg)} kcal`} />
      <${Row} k="Trend weight change" a=${dW == null ? '–' : `${minus(wt(dW), 1)} ${unitLabel()}`} />
      <${Row} k="Expenditure estimate" a=${`${Math.floor(currentExpenditure() || 0)} kcal${hold ? ' (on hold)' : ''}`} />
    </div>
    ${hold && html`<div class="hint">${hold.title}. ${est.hold === 'weight' ? 'Weigh in' : 'Log a few more days'} first if you want targets based on an up-to-date estimate.</div>`}
    ${next ? html`<div class="grp"><span>${manual ? 'Your manual program stays as is' : 'New daily targets'}</span></div>
      <div class="note">
        <${Row} k="Calories" a=${cur ? r0(cur.calories) : '–'} b=${manual ? null : r0(next.calories)} />
        <${Row} k="Protein" a=${cur ? r0(cur.protein) + ' g' : '–'} b=${manual ? null : r0(next.protein) + ' g'} />
        <${Row} k="Fat" a=${cur ? r0(cur.fat) + ' g' : '–'} b=${manual ? null : r0(next.fat) + ' g'} />
        <${Row} k="Carbs" a=${cur ? r0(cur.carbs) + ' g' : '–'} b=${manual ? null : r0(next.carbs) + ' g'} />
      </div>
      <div class="hint">Calories = expenditure ${next.deficit >= 0 ? '−' : '+'} ${r0(Math.abs(next.deficit))} kcal to match your goal rate.</div>`
    : html`<div class="hint">Log your weight and a few days of food first so targets can be calculated.</div>`}
    <div class="row2" style="margin-top:16px">
      <button class="btn" onClick=${() => { if (prog) saveProgram({ ...prog, id: newId('p'), startDate: t, src: 'app' }); toast('Targets kept for another week'); close(); }}>Keep current</button>
      <button class="btn primary" disabled=${!next || manual} onClick=${() => { saveProgram(programFrom(next)); toast('Targets updated'); close(); }}>Accept new targets</button>
    </div>
  </div>`;
}

function ProgramEditor({ close, isNew }) {
  const cur = currentProgram();
  const [type, setType] = useState(isNew ? 'coached' : cur ? cur.type : 'coached');
  const [perDay, setPerDay] = useState(cur ? cur.days.some((d) => d.calories !== cur.days[0].calories || d.protein !== cur.days[0].protein) : false);
  const [days, setDays] = useState(() => (cur ? cur.days.map((d) => ({ ...d })) : Array.from({ length: 7 }, () => ({ calories: 2000, protein: 150, fat: 65, carbs: 200 }))));
  const coach = proposeProgram();
  const setCell = (i, k, v) => { const n = days.map((d) => ({ ...d })); const val = Math.max(0, Math.round(Number(v) || 0)); if (perDay) n[i][k] = val; else for (const d of n) d[k] = val; setDays(n); };
  const fromMacros = () => setDays(days.map((d) => ({ ...d, calories: Math.round(4 * d.protein + 4 * d.carbs + 9 * d.fat) })));
  const save = () => {
    if (type === 'coached') {
      if (!coach) { toast('Not enough data to coach yet'); return; }
      saveProgram(programFrom(coach));
    } else {
      const base = { type: 'manual', days, expenditure: Math.round(currentExpenditure() || 0), weightLb: Math.round((currentTrend() || 0) * 10) / 10, mode: 'Manual', src: 'app' };
      if (isNew || !cur) saveProgram({ ...base, id: newId('p'), startDate: today() }); else saveProgram({ ...cur, ...base });
    }
    toast('Program saved'); close();
  };
  const rows = perDay ? days.map((d, i) => [WEEKDAYS[(i + 1) % 7].slice(0, 3), d, i]) : [['Daily', days[0], 0]];
  return html`<div>
    <div class="sheet-head"><h2>${isNew ? 'New program' : 'Edit program'}</h2><button class="iconbtn" onClick=${close} aria-label="Close"><${Icon} name="close" size=${20} /></button></div>
    <div class="seg" style="margin:0">${[['coached', 'Coached'], ['manual', 'Manual']].map(([k, l]) => html`<button class=${cls(type === k && 'on')} onClick=${() => setType(k)}>${l}</button>`)}</div>
    ${type === 'coached' ? html`
      <div class="hint">Coached: targets follow your expenditure estimate and goal rate, and are refreshed at each weekly check-in.</div>
      ${coach ? html`<div class="note" style="margin-top:12px">
        <div class="kv"><span>Expenditure</span><span>${r0(coach.expenditure)} kcal</span></div>
        <div class="kv"><span>Calories</span><span><b>${r0(coach.calories)}</b> kcal</span></div>
        <div class="kv"><span>Protein / Fat / Carbs</span><span><b>${r0(coach.protein)} / ${r0(coach.fat)} / ${r0(coach.carbs)}</b> g</span></div>
      </div>` : html`<div class="hint">Log weight and food for a few days to get coached targets.</div>`}`
    : html`
      <div class="hint">Manual: you choose the targets; they stay fixed until you change them.</div>
      <div style="display:grid;grid-template-columns:44px repeat(4,1fr);gap:6px;margin-top:12px;align-items:center;font-size:12.5px">
        <span></span><span class="muted">kcal</span><span class="muted">Protein</span><span class="muted">Fat</span><span class="muted">Carbs</span>
        ${rows.map(([label, d, i]) => html`<span class="muted">${label}</span>
          ${['calories', 'protein', 'fat', 'carbs'].map((k) => html`<input class="input" style="padding:9px 8px" type="text" inputmode="numeric" value=${d[k]} onInput=${(e) => setCell(i, k, e.target.value)} />`)}`)}
      </div>
      <div class="pills" style="border:0;margin-top:6px">
        <button class="pillbtn" onClick=${() => setPerDay(!perDay)}>${perDay ? 'Same every day' : 'Different by day'}</button>
        <button class="pillbtn" onClick=${fromMacros}>Calories from macros</button>
      </div>`}
    <button class="btn primary block-btn" onClick=${save}>${isNew ? 'Start program today' : 'Save'}</button>
  </div>`;
}

function GoalEditor({ close, isNew }) {
  const cur = activeGoal();
  const w = currentTrend();
  const base = !isNew && cur ? cur : null;
  const [type, setType] = useState(base ? base.type : 'lose');
  const [goalW, setGoalW] = useState(base && base.goalLb != null ? String(Math.round(wt(base.goalLb) * 10) / 10) : w ? String(Math.round(wt(w))) : '');
  const [pct, setPct] = useState(base ? String(base.ratePct) : '0.5');
  const p = Math.abs(Number(pct) || 0);
  const g = Number(String(goalW).replace(',', '.'));
  const rateLb = w ? (p / 100) * w : 0;
  const okW = type === 'maintain' || (Number.isFinite(g) && g > 20);
  const dirOk = type === 'maintain' || !w || (type === 'lose' ? toLb(g) < w : toLb(g) > w);
  const save = () => {
    const t = today();
    const goalLb = type === 'maintain' ? Math.round((w || 0) * 10) / 10 : Math.round(toLb(g) * 100) / 100;
    if (base) saveGoal({ ...base, type, goalLb, ratePct: type === 'maintain' ? 0 : p });
    else {
      if (cur) saveGoal({ ...cur, status: 'ended', endDate: t, endLb: w });
      saveGoal({ id: newId('g'), type, status: 'active', startDate: t, endDate: null, goalLb, ratePct: type === 'maintain' ? 0 : p, startLb: w, src: 'app' });
    }
    // keep a coached program in step with the goal
    const prog = currentProgram();
    if (!prog || prog.type === 'coached') { const next = proposeProgram(activeGoal()); if (next) saveProgram(programFrom(next)); }
    toast('Goal saved'); close();
  };
  return html`<div>
    <div class="sheet-head"><h2>${base ? 'Edit goal' : 'New goal'}</h2><button class="iconbtn" onClick=${close} aria-label="Close"><${Icon} name="close" size=${20} /></button></div>
    <div class="seg" style="margin:0">${[['lose', 'Lose'], ['maintain', 'Maintain'], ['gain', 'Gain']].map(([k, l]) => html`<button class=${cls(type === k && 'on')} onClick=${() => setType(k)}>${l}</button>`)}</div>
    ${type !== 'maintain' && html`
      <div class="row2">
        <label class="field"><span>Goal weight (${unitLabel()})</span><input type="text" inputmode="decimal" value=${goalW} onInput=${(e) => setGoalW(e.target.value)} /></label>
        <label class="field"><span>Rate (% of body weight / week)</span><input type="text" inputmode="decimal" value=${pct} onInput=${(e) => setPct(e.target.value)} /></label>
      </div>
      <div class="pills" style="border:0;margin-top:2px">${['0.25', '0.5', '0.6', '0.75', '1'].map((v) => html`<button class="pillbtn" onClick=${() => setPct(v)}>${v}%</button>`)}</div>
      <div class="hint">${w ? `That is about ${r1(wt(rateLb))} ${unitLabel()} per week, a ${r0(rateLb * 500)} kcal daily ${type === 'lose' ? 'deficit' : 'surplus'}. Current trend weight: ${fmtWt(w)} ${unitLabel()}.` : 'Log your weight to see the weekly rate.'}</div>
      ${!dirOk && html`<div class="err">For a ${type === 'lose' ? 'loss' : 'gain'} goal the goal weight should be ${type === 'lose' ? 'below' : 'above'} your current trend weight.</div>`}`}
    ${type === 'maintain' && html`<div class="hint">Calories will be set to your expenditure estimate.</div>`}
    <button class="btn primary block-btn" disabled=${!okW || (type !== 'maintain' && !(p > 0))} onClick=${save}>${base ? 'Save goal' : 'Start goal today'}</button>
  </div>`;
}

function ProgramGrid({ prog }) {
  const maxK = Math.max(...prog.days.map((d) => 4 * d.protein + 9 * d.fat + 4 * d.carbs), 1);
  const H = 203.5;
  return html`<div class="prog">
    ${prog.days.map((d, i) => html`<div class="col">
      <div class="kc">${r0(d.calories)}</div>
      ${[['protein', 4, 'var(--protein)', 'P'], ['fat', 9, 'var(--fat)', 'F'], ['carbs', 4, 'var(--carbs)', 'C']].map(([k, f, c, l]) => html`<div class="mb" style=${`height:${Math.max(18, ((d[k] * f) / maxK) * H)}px;background:${c}`}>${r0(d[k])} ${l}</div>`)}
      <div class="dl">${WD1_MON[i]}</div>
    </div>`)}
  </div>`;
}

export function Strategy() {
  useStore();
  const prog = currentProgram();
  const goal = activeGoal();
  const gi = goalInfo();
  const ci = checkinStatus();
  const w = currentTrend();
  const cycle = ci.due ? 1 : (7 - ci.daysUntil) / 7;
  const past = state.goals.filter((g) => g.status !== 'active').slice().reverse();
  const rate = goal && w ? goalRateLb(goal, w) : 0;
  const reopen = async () => {
    const prev = past[0];
    if (!prev) { toast('No previous goal'); return; }
    if (!(await confirmDialog({ title: 'Reopen previous goal?', message: `Your current goal will be removed and the goal from ${fmtFull(prev.startDate)} becomes active again.`, ok: 'Reopen' }))) return;
    if (goal) deleteGoal(goal.id);
    saveGoal({ ...prev, status: 'active', endDate: null, endLb: null });
  };
  return html`
    <div class="top">
      <div class="titlebar"><h1 class="h-title">Strategy</h1>
        <div class="h-actions"><button class="iconbtn" aria-label="Strategy actions" onClick=${() => openSheet(StrategyMenu)}><${Icon} name="more_vert" size=${20} /></button></div></div>
      <button class="checkring" style="width:100%" onClick=${openCheckIn}>
        <${Ring} size=${185} stroke=${3.6} fraction=${gi ? gi.fraction : 0} color="var(--goal)" start=${0} />
        <${Ring} size=${160} stroke=${3.6} fraction=${cycle} color="#fff" start=${0} />
        <div class="mid"><div class="big">${ci.due ? 'CHECK IN' : `${ci.daysUntil} DAY${ci.daysUntil === 1 ? '' : 'S'}`}</div><small>${ci.due ? 'tap to update targets' : 'until check-in'}</small></div>
      </button>
      <div class="legend-btns">
        <button onClick=${() => nav('/goal-progress')}><${Icon} name="track_changes" size=${22} style="color:var(--goal)" />Goal</button>
        <button onClick=${openCheckIn}><${Icon} name="event" fill size=${22} />Check-In</button>
      </div>
    </div>
    <section class="section strat">
      <h2 class="h2">In Progress</h2>
      <div class="block">
        ${prog ? html`<h3>${prog.type === 'manual' ? 'Manual Program' : 'Coached Program'}</h3><div class="sub">${fmtMonthDay(prog.startDate)} - Now</div><${ProgramGrid} prog=${prog} />`
          : html`<h3>No program yet</h3><div class="sub">Create a program to get daily calorie and macro targets.</div>`}
        <div class="pills">
          <button class="pillbtn" onClick=${() => openSheet(ProgramEditor, { isNew: true })}><${Icon} name="refresh" size=${17} />New Program</button>
          ${prog && html`<button class="pillbtn" onClick=${() => openSheet(ProgramEditor, { isNew: false })}><${Icon} name="edit" fill size=${16} />Edit Program</button>`}
        </div>
      </div>
      <div class="block">
        ${goal ? html`<h3>${GOAL_TITLE[goal.type]}</h3><div class="sub">${fmtMonthDay(goal.startDate)} - Now</div>
          <div class="goalstats">
            <div><b>${goal.goalLb != null ? Math.round(wt(goal.goalLb) * 10) / 10 : '–'}<small>${unitLabel()}</small></b><span>Goal Weight</span></div>
            <div><b>${goal.type === 'maintain' ? '0' : minus(wt(rate), 2)}<small>${unitLabel()}</small></b><span>Goal Rate</span></div>
            <div><b>${goal.type === 'maintain' ? '0' : minus(goal.type === 'lose' ? -goal.ratePct : goal.ratePct, 1)}<small>%</small></b><span>Goal Rate</span></div>
          </div>` : html`<h3>No goal yet</h3><div class="sub">Set a goal weight and rate to get coached targets.</div>`}
        <div class="pills">
          <button class="pillbtn" onClick=${() => openSheet(GoalEditor, { isNew: true })}><${Icon} name="add" size=${17} />New Goal</button>
          ${goal && html`<button class="pillbtn" onClick=${() => openSheet(GoalEditor, { isNew: false })}><${Icon} name="edit" fill size=${16} />Edit Goal</button>`}
          ${past.length > 0 && html`<button class="pillbtn" onClick=${reopen}><${Icon} name="undo" size=${17} />Reopen Previous Goal</button>`}
        </div>
      </div>
    </section>
    <section class="section">
      <h2 class="h2">Goal History</h2>
      ${past.length ? html`<div class="rows">${past.map((g) => html`<div class="rowi">
        <span><b>${GOAL_TITLE[g.type].replace(' Goal', '')} to ${g.goalLb != null ? fmtWt(g.goalLb) : '–'} ${unitLabel()}</b><small>${fmtFull(g.startDate)} – ${g.endDate ? fmtFull(g.endDate) : ''} · ${g.endDate ? diffDays(g.startDate, g.endDate) : 0} days</small></span>
        <span class="delta">${g.startLb != null && g.endLb != null ? `${fmtWt(g.startLb)} → ${fmtWt(g.endLb)}` : g.status === 'completed' ? 'Completed' : ''}</span>
      </div>`)}</div>` : html`<div class="note">Finished goals will be listed here.</div>`}
    </section>
    <section class="section">
      <h2 class="h2">Program History</h2>
      <div class="rows">${state.programs.slice().reverse().slice(0, 12).map((p) => html`<div class="rowi">
        <span><b>${r0(p.days[0].calories)} kcal · ${r0(p.days[0].protein)}P ${r0(p.days[0].fat)}F ${r0(p.days[0].carbs)}C</b><small>${fmtFull(p.startDate)} · ${p.type === 'manual' ? 'Manual' : 'Coached'}</small></span>
        <span class="delta">${p.expenditure ? `TDEE ${r0(p.expenditure)}` : ''}</span></div>`)}
        ${!state.programs.length && html`<div class="rowi"><span><small>No programs yet.</small></span></div>`}
      </div>
    </section>`;
}

function StrategyMenu({ close }) {
  const go = (fn) => () => { close(); fn(); };
  return html`<div class="menu">
    <button onClick=${go(openCheckIn)}><span class="mi"><${Icon} name="event" size=${20} /></span><span>Check in now<small>Recalculate targets from your latest data</small></span></button>
    <button onClick=${go(() => openSheet(GoalEditor, { isNew: true }))}><span class="mi"><${Icon} name="track_changes" size=${20} /></span><span>New goal</span></button>
    <button onClick=${go(() => openSheet(ProgramEditor, { isNew: true }))}><span class="mi"><${Icon} name="refresh" size=${20} /></span><span>New program</span></button>
    <button onClick=${go(() => nav('/settings'))}><span class="mi"><${Icon} name="settings" size=${20} /></span><span>Check-in day & profile<small>Settings</small></span></button>
  </div>`;
}
