// App shell: routes, bottom search bar and tab bar.

import { html, Icon, useRoute, useStore, nav, navKind, SheetHost, ToastHost, openSheet, cls } from './h.js';
import { state, isEmpty } from '../lib/store.js';
import { today } from '../lib/dates.js';
import { Dashboard } from './dashboard.js';
import { FoodLog } from './foodlog.js';
import { Strategy } from './strategy.js';
import { More, Settings, ImportScreen, FoodLibrary, WeightHistory } from './more.js';
import { WeightTrend, Expenditure } from './detail.js';
import { EnergyBalance, GoalProgress, HabitDetail, NutritionOverview, NutrientDetail } from './detail2.js';
import { openSearch, openScanner, AddMenu } from './foodsearch.js';
import { Onboarding } from './onboarding.js';

const TABS = [
  ['/dashboard', 'Dashboard', 'dashboard'],
  ['/log', 'Food Log', 'nutrition'],
  null,
  ['/strategy', 'Strategy', 'bubble_chart'],
  ['/more', 'More', 'pending'],
];

function match(path) {
  const [, a, b] = path.split('/');
  switch (a) {
    case 'dashboard': return { C: Dashboard, tab: '/dashboard', search: true };
    case 'log': return { C: FoodLog, props: { date: b || today() }, tab: '/log', search: true };
    case 'strategy': return { C: Strategy, tab: '/strategy', search: true };
    case 'more': return { C: More, tab: '/more' };
    case 'settings': return { C: Settings, tab: '/more' };
    case 'import': return { C: ImportScreen, tab: '/more' };
    case 'library': return { C: FoodLibrary, tab: '/more' };
    case 'weights': return { C: WeightHistory, tab: '/more' };
    case 'weight-trend': return { C: WeightTrend, tab: '/dashboard' };
    case 'expenditure': return { C: Expenditure, tab: '/dashboard' };
    case 'energy-balance': return { C: EnergyBalance, tab: '/dashboard' };
    case 'goal-progress': return { C: GoalProgress, tab: '/dashboard' };
    case 'habit': return { C: HabitDetail, props: { kind: b }, tab: '/dashboard' };
    case 'nutrition': return { C: NutritionOverview, tab: '/dashboard' };
    case 'nutrient': return { C: NutrientDetail, props: { id: b }, tab: '/dashboard' };
    default: return { C: Dashboard, tab: '/dashboard', search: true };
  }
}

export function App() {
  useStore();
  const path = useRoute();
  if (!state.ready) return html`<div class="boot">Loading…</div>`;
  if (isEmpty() && !state.settings.onboarded && !path.startsWith('/import')) {
    return html`<div class="app"><${Onboarding} /><${SheetHost} /><${ToastHost} /></div>`;
  }
  const m = match(path);
  const logDate = m.C === FoodLog ? m.props.date : today();
  return html`
    <div class="app">
      <main class=${cls('screen', !m.search && 'no-search', 'enter-' + navKind)} key=${path.split('/')[1]}>
        <${m.C} ...${m.props || {}} />
      </main>
      <div class="bottom"><div class="bottom-inner">
        ${m.search && html`<div class="searchwrap">
          <div class="searchbar" role="search">
            <button class="grow" style="display:flex;gap:14px;align-items:center;height:100%;text-align:left" onClick=${() => openSearch({ date: logDate })} aria-label="Search for a food">
              <${Icon} name="search" size=${21} /><span>Search for a food</span>
            </button>
            <button onClick=${() => openScanner({ date: logDate })} aria-label="Scan a barcode"><${Icon} name="barcode_scanner" size=${22} /></button>
          </div></div>`}
        <nav class="tabbar">
          ${TABS.map((t) => (t
            ? html`<button class=${cls('tab', m.tab === t[0] && 'on')} onClick=${() => nav(t[0])}><${Icon} name=${t[2]} size=${25} fill=${m.tab === t[0]} /><span>${t[1]}</span></button>`
            : html`<button class="fab" aria-label="Add" onClick=${() => openSheet(AddMenu, { date: logDate })}><${Icon} name="add" size=${26} /></button>`))}
        </nav>
      </div></div>
      <${SheetHost} /><${ToastHost} />
    </div>`;
}
