// First-run screen: import existing data or start fresh with a short profile.

import { html, useState, nav, toLb, cls } from './h.js';
import { state, updateSettings, setWeight, saveGoal, saveProgram, newId } from '../lib/store.js';
import { today } from '../lib/dates.js';
import { computeProgram } from '../lib/algo/program.js';
import { initialExpenditureEstimate } from '../lib/algo/expenditure.js';

export function Onboarding() {
  const [step, setStep] = useState(0);
  const [f, setF] = useState({ units: 'lb', sex: 'male', birthday: '', height: '', weight: '', goalType: 'lose', goalWeight: '', pct: '0.5', activity: 'Mostly Sedentary' });
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const num = (k) => Number(String(f[k]).replace(',', '.')) || 0;
  const metric = f.units === 'kg';
  const ok = num('weight') > 20 && num('height') > 20;
  const finish = () => {
    const heightCm = metric ? num('height') : num('height') * 2.54;
    const lb = metric ? num('weight') / 0.45359237 : num('weight');
    updateSettings({ units: f.units, onboarded: true, profile: { sex: f.sex, birthday: f.birthday || null, heightCm, activity: f.activity } });
    setWeight(today(), lb, { src: 'app' });
    const age = f.birthday ? Math.floor((Date.now() - Date.parse(f.birthday)) / 31557600000) : 30;
    const exp = initialExpenditureEstimate({ sex: f.sex, ageYears: age, heightCm, weightLb: lb, activity: f.activity });
    const pct = f.goalType === 'maintain' ? 0 : Math.abs(num('pct'));
    const goalLb = f.goalType === 'maintain' || !num('goalWeight') ? lb : (metric ? num('goalWeight') / 0.45359237 : num('goalWeight'));
    saveGoal({ id: newId('g'), type: f.goalType, status: 'active', startDate: today(), endDate: null, goalLb, ratePct: pct, startLb: lb, src: 'app' });
    const t = computeProgram({ expenditure: exp, weightLb: lb, goalType: f.goalType, rateLbPerWeek: (pct / 100) * lb, heightCm, sex: f.sex });
    const day = { calories: t.calories, protein: t.protein, fat: t.fat, carbs: t.carbs };
    saveProgram({ id: newId('p'), startDate: today(), type: 'coached', days: Array.from({ length: 7 }, () => ({ ...day })), expenditure: Math.round(exp), weightLb: Math.round(lb * 10) / 10, mode: 'Dynamic', src: 'app' });
    nav('/dashboard', { replace: true });
  };
  if (step === 0) {
    return html`<div class="onboard">
      <h1>Macros</h1>
      <p>Track food, weight and energy expenditure. Your data stays on this device.</p>
      <button class="btn primary" onClick=${() => nav('/import')}>Import my MacroFactor data</button>
      <button class="btn" onClick=${() => setStep(1)}>Start fresh</button>
      <p class="hint">Tip: on iPhone, open this page in Safari, tap Share → Add to Home Screen to install it as an app. Import after installing — the home-screen app keeps its own storage.</p>
    </div>`;
  }
  return html`<div class="onboard" style="gap:4px">
    <h1 style="font-size:20px">About you</h1>
    <div class="field"><span>Units</span><div class="seg" style="margin:0">${['lb', 'kg'].map((u) => html`<button class=${cls(f.units === u && 'on')} onClick=${() => setF({ ...f, units: u })}>${u}</button>`)}</div></div>
    <div class="row2">
      <label class="field"><span>Sex</span><select value=${f.sex} onChange=${set('sex')}><option value="male">Male</option><option value="female">Female</option></select></label>
      <label class="field"><span>Birthday</span><input type="date" value=${f.birthday} onInput=${set('birthday')} /></label>
    </div>
    <div class="row2">
      <label class="field"><span>Height (${metric ? 'cm' : 'inches'})</span><input type="text" inputmode="decimal" value=${f.height} onInput=${set('height')} /></label>
      <label class="field"><span>Current weight (${f.units})</span><input type="text" inputmode="decimal" value=${f.weight} onInput=${set('weight')} /></label>
    </div>
    <label class="field"><span>Activity</span><select onChange=${set('activity')}>${['Mostly Sedentary', 'Lightly Active', 'Moderately Active', 'Very Active'].map((a) => html`<option value=${a} selected=${a === f.activity}>${a}</option>`)}</select></label>
    <div class="field"><span>Goal</span><div class="seg" style="margin:0">${[['lose', 'Lose'], ['maintain', 'Maintain'], ['gain', 'Gain']].map(([k, l]) => html`<button class=${cls(f.goalType === k && 'on')} onClick=${() => setF({ ...f, goalType: k })}>${l}</button>`)}</div></div>
    ${f.goalType !== 'maintain' && html`<div class="row2">
      <label class="field"><span>Goal weight (${f.units})</span><input type="text" inputmode="decimal" value=${f.goalWeight} onInput=${set('goalWeight')} /></label>
      <label class="field"><span>Rate (% body weight / week)</span><input type="text" inputmode="decimal" value=${f.pct} onInput=${set('pct')} /></label>
    </div>`}
    <button class="btn primary block-btn" disabled=${!ok} onClick=${finish}>Create my plan</button>
    <button class="btn ghost block-btn" onClick=${() => setStep(0)}>Back</button>
  </div>`;
}
export { toLb, state };
