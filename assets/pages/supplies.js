/* supplies.js — scenario inventory */

import { $, $$, state, save, log, toast, openModal, resetState, nf } from '../core.js';
import { ITEM_META } from '../data.js';
import { pill, meter, stat, emptyState } from '../ui.js';

/* daily demand used for cover and burn projections (scenario planning figure) */
const DEMAND = { water: 420, kits: 34, food: 96, shelter: 28, power: 18 };

let view = 'all';

const lineOf = (it) => ({ ...it, days: it.qty / (DEMAND[it.id] || 1) });

function renderStats() {
  const s = state();
  const lines = s.stock.map(lineOf);
  const low = lines.filter((l) => l.qty < l.par * 0.45);
  const critical = lines.filter((l) => l.days < 1.5);
  $('#stockStats').innerHTML = [
    stat({ label: 'Stock lines', value: String(lines.length), foot: 'Five commodity classes across 3 hubs', provenance: 'Simulated' }),
    stat({ label: 'Below par', value: String(low.length), foot: low.length ? low.map((l) => l.name).join(', ') : 'All lines above 45% of par', provenance: 'Simulated' }),
    stat({ label: 'Critical cover', value: String(critical.length), foot: critical.length ? critical.map((l) => `${l.name} (${l.days.toFixed(1)} d)`).join(', ') : 'No line under 1.5 days of cover', provenance: 'Simulated' }),
    stat({ label: 'Request volume', value: String(state().requests.filter((r) => r.status !== 'delivered').length), foot: 'Open relief requests drawing on this stock', provenance: 'Simulated' }),
  ].join('');
}

function renderTable() {
  const s = state();
  const lines = s.stock.map(lineOf).filter((l) => (view === 'low' ? l.qty < l.par * 0.45 : true));
  $('#stockBody').innerHTML = lines.length ? lines.map((l) => {
    const pct = (l.qty / l.par) * 100;
    const tone = l.qty < l.par * 0.2 ? 'bad' : l.qty < l.par * 0.45 ? 'warn' : 'ok';
    const days = l.days;
    const dayTone = days < 1.5 ? 'bad' : days < 3 ? 'warn' : 'ok';
    return `<tr>
      <td><span class="cell-main">${l.name}</span><span class="cell-sub">${ITEM_META[l.id]?.unit || l.unit} · reorder point ${Math.round(l.par * 0.45).toLocaleString('en-IN')}</span></td>
      <td>${l.hub}<span class="cell-sub">${l.km} km from response area</span></td>
      <td><b class="num">${l.qty.toLocaleString('en-IN')}</b></td>
      <td class="tiny num">${l.par.toLocaleString('en-IN')}</td>
      <td>${meter(pct)}<span class="cell-sub">${Math.round(pct)}% of par</span></td>
      <td>${pill(`${days.toFixed(1)} d`, dayTone)}</td>
      <td><button class="btn sm" type="button" data-move="${l.id}">Record movement</button></td>
    </tr>`;
  }).join('') : `<tr><td colspan="7">${emptyState('Nothing below par', 'Every line is holding above the 45% reorder threshold.')}</td></tr>`;

  $$('[data-move]').forEach((b) => b.addEventListener('click', () => movementFlow(b.dataset.move)));
}

function renderBurn() {
  const lines = state().stock.map(lineOf);
  const totalDaily = lines.reduce((a, l) => a + (DEMAND[l.id] || 0), 0);
  $('#burnBody').innerHTML = lines.map((l) => {
    const daily = DEMAND[l.id] || 0;
    const pct = daily / totalDaily * 100;
    return `<div>
      <div style="display:flex;align-items:baseline;gap:8px">
        <b style="font-size:12.5px">${l.name}</b>
        <span class="tiny" style="margin-left:auto">${daily.toLocaleString('en-IN')} ${ITEM_META[l.id]?.unit || ''}/day · ${pct.toFixed(0)}% of draw</span>
      </div>
      ${meter(pct * 2.4)}
      <div class="tiny" style="margin-top:4px">Cover at this rate: <b>${l.days.toFixed(1)} days</b>${l.days < 2 ? ' — plan a resupply now' : ''}</div>
    </div>`;
  }).join('') + `<div class="note info"><span>ⓘ</span><div>Consumption rates are a scenario planning assumption, not a measured burn. Change them by recording a movement.</div></div>`;
}

function renderReorder() {
  const low = state().stock.map(lineOf).filter((l) => l.qty < l.par * 0.6).sort((a, b) => a.qty / a.par - b.qty / b.par);
  $('#reorderBody').innerHTML = low.length ? low.map((l) => {
    const gap = Math.max(0, l.par - l.qty);
    const urgent = l.days < 2;
    return `<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
      <div style="min-width:150px">
        <b style="font-size:12.5px">${l.name}</b>
        <div class="tiny">${l.hub} · ${l.days.toFixed(1)} days cover</div>
      </div>
      <span class="tiny num" style="margin-left:auto">short ${gap.toLocaleString('en-IN')} ${ITEM_META[l.id]?.unit || ''}</span>
      ${pill(urgent ? 'Urgent' : 'Plan', urgent ? 'bad' : 'warn')}
      <button class="btn sm" type="button" data-reorder="${l.id}">Request</button>
    </div>`;
  }).join('') : `<div class="empty"><b>No replenishment needed</b>All lines are above 60% of par.</div>`;

  $$('[data-reorder]').forEach((b) => b.addEventListener('click', () => reorderFlow(b.dataset.reorder)));
}

function movementFlow(id) {
  const it = state().stock.find((x) => x.id === id);
  openModal({
    kicker: 'STOCK MOVEMENT · SIMULATED LEDGER',
    title: `Record a movement · ${it.name}`,
    text: 'Records a receipt or issue against the exercise ledger. This does not send anything to a depot.',
    summary: `<div class="summary-box">
      <div class="summary-row"><span>On hand now</span><b>${it.qty.toLocaleString('en-IN')} ${it.unit}</b></div>
      <div class="summary-row"><span>Par level</span><b>${it.par.toLocaleString('en-IN')} ${it.unit}</b></div>
      <div class="field"><label for="mvKind">Movement</label>
        <select id="mvKind"><option value="in">Receipt (+) from hub resupply</option><option value="out">Issue (−) to a request</option></select>
      </div>
      <div class="field"><label for="mvQty">Quantity (${it.unit})</label><input id="mvQty" type="number" min="1" step="1" value="50"></div>
    </div>`,
    confirm: 'Record movement',
    onConfirm: () => {
      const kind = document.getElementById('mvKind').value;
      const qty = Math.max(0, Math.round(Number(document.getElementById('mvQty').value) || 0));
      if (!qty) { toast('Enter a quantity above zero', 'warn'); return false; }
      const next = kind === 'in' ? it.qty + qty : Math.max(0, it.qty - qty);
      it.qty = next;
      save();
      log('Supply coordinator', `recorded a ${kind === 'in' ? 'receipt' : 'issue'} of ${nf(qty)} ${it.unit} ${it.name.toLowerCase()} · stock now ${nf(next)}`, kind === 'in' ? 'ok' : 'warn');
      toast(`${it.name}: ${nf(next)} ${it.unit}`);
      renderAll();
    },
  });
}

function reorderFlow(id) {
  const it = state().stock.find((x) => x.id === id);
  const gap = Math.max(0, it.par - it.qty);
  openModal({
    kicker: 'REPLENISHMENT REQUEST',
    title: `Request ${nf(gap)} ${it.unit} · ${it.name}`,
    text: `Queues a replenishment note to ${it.hub} for the exercise. No purchase order is raised and no supplier is contacted.`,
    summary: `<div class="summary-box">
      <div class="summary-row"><span>Shortfall to par</span><b>${nf(gap)} ${it.unit}</b></div>
      <div class="summary-row"><span>Source hub</span><b>${it.hub}</b></div>
      <div class="summary-row"><span>Estimated road distance</span><b>${it.km} km</b></div>
    </div>`,
    confirm: 'Queue replenishment note',
    onConfirm: () => {
      log('Supply coordinator', `queued a replenishment note for ${nf(gap)} ${it.unit} ${it.name.toLowerCase()} at ${it.hub}`, 'info');
      toast('Replenishment note queued');
    },
  });
}

function renderAll() {
  renderStats();
  renderTable();
  renderBurn();
  renderReorder();
}

$$('[data-view]').forEach((b) => b.addEventListener('click', () => {
  view = b.dataset.view;
  $$('[data-view]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  renderTable();
}));

$('#resetStock').addEventListener('click', () => {
  openModal({
    kicker: 'RESET EXERCISE DATA',
    title: 'Reset stock to the opening baseline?',
    text: 'This restores opening quantities, request statuses and the audit trail for the demo. Assignments in the fleet board are cleared too.',
    confirm: 'Reset demo data',
    danger: true,
    onConfirm: () => {
      resetState();
      log('Commander', 'reset the exercise baseline', 'info');
      toast('Exercise baseline restored');
      renderAll();
    },
  });
});

window.addEventListener('relay:state', renderAll);
renderAll();
