/* fleet.js — scenario vehicle board */

import { $, $$, state, save, log, toast, openModal, ago } from '../core.js';
import { HUBS, fleet, STATUS_META } from '../data.js';
import { pill, meter, stat, emptyState } from '../ui.js';

const all = fleet(HUBS);
const s = state();
s.assignments ||= {};

let filter = 'all';
let query = '';

const statusOf = (v) => (s.assignments[v.id] ? 'enroute' : v.status);

function visible() {
  return all.filter((v) => {
    if (filter !== 'all' && statusOf(v) !== filter) return false;
    if (!query) return true;
    const hay = `${v.id} ${v.type} ${v.driver} ${v.hub}`.toLowerCase();
    return hay.includes(query.toLowerCase());
  });
}

function renderStats() {
  const counts = { ready: 0, enroute: 0, maintenance: 0, offline: 0 };
  all.forEach((v) => { counts[statusOf(v)]++; });
  $('#fleetStats').innerHTML = [
    stat({ label: 'Total vehicles', value: String(all.length), foot: 'Scenario fleet · 3 staging hubs', provenance: 'Simulated' }),
    stat({ label: 'Ready now', value: String(counts.ready), foot: `${Math.round((counts.ready / all.length) * 100)}% of the fleet available`, provenance: 'Simulated' }),
    stat({ label: 'Committed', value: String(counts.enroute), foot: 'En route or assigned to a request', provenance: 'Simulated' }),
    stat({ label: 'Unavailable', value: String(counts.maintenance + counts.offline), foot: `${counts.maintenance} in service · ${counts.offline} offline`, provenance: 'Simulated' }),
  ].join('');
}

function renderTable() {
  const rows = visible();
  $('#fleetBody').innerHTML = rows.length ? rows.map((v) => {
    const st = statusOf(v);
    const meta = STATUS_META[st];
    const pct = (v.payload / v.capacity) * 100;
    return `<tr>
      <td><span class="cell-main">${v.id}</span><span class="cell-sub">${v.type} · ${v.capacity.toLocaleString('en-IN')} ${v.unit}</span></td>
      <td>${v.driver}</td>
      <td>${v.hub}</td>
      <td>${pill(meta.label, meta.tone, true)}${v.note ? `<span class="cell-sub">${v.note}</span>` : ''}</td>
      <td style="min-width:120px">${v.payload ? `<span class="tiny">${v.payload.toLocaleString('en-IN')} / ${v.capacity.toLocaleString('en-IN')}</span>${meter(pct)}` : '<span class="tiny">empty</span>'}</td>
      <td>${v.fuel}%</td>
      <td class="tiny">${ago(v.ping)}</td>
      <td>${v.status === 'offline' || v.status === 'maintenance' ? '' : `<button class="btn sm" type="button" data-assign="${v.id}">Assign</button>`}</td>
    </tr>`;
  }).join('') : `<tr><td colspan="8">${emptyState('No vehicles match', 'Clear the search or pick another status filter.')}</td></tr>`;

  $('#fleetCount').textContent = `Showing ${rows.length} of ${all.length} vehicles.`;
  $$('[data-assign]').forEach((b) => b.addEventListener('click', () => assignFlow(b.dataset.assign)));

  const assigned = Object.entries(s.assignments);
  $('#assignBody').innerHTML = assigned.length ? assigned.map(([vid, reqId]) => {
    const v = all.find((x) => x.id === vid);
    const r = s.requests.find((x) => x.id === reqId);
    return `<tr>
      <td><span class="cell-main">${vid}</span><span class="cell-sub">${v?.type || ''}</span></td>
      <td>${r ? `<span class="cell-main">${r.site}</span><span class="cell-sub">${r.sector}</span>` : 'unknown request'}</td>
      <td class="tiny">${v ? ago(v.ping) : '—'}</td>
      <td><button class="btn sm ghost" type="button" data-release="${vid}">Release</button></td>
    </tr>`;
  }).join('') : `<tr><td colspan="4">${emptyState('Nothing committed', 'Assign a vehicle from the board above to build the dispatch list.')}</td></tr>`;

  $$('[data-release]').forEach((b) => b.addEventListener('click', () => {
    const v = all.find((x) => x.id === b.dataset.release);
    delete s.assignments[b.dataset.release];
    save();
    log('Commander', `released ${b.dataset.release} from its assignment`, 'info');
    toast(`${b.dataset.release} released`);
    renderAll();
  }));
}

function renderReadiness() {
  const buckets = [
    { label: 'Scheduled service', desc: 'Brakes, tyres or pump servicing logged by the workshop.', list: all.filter((v) => statusOf(v) === 'maintenance') },
    { label: 'No satellite check-in', desc: 'Position older than the check-in window — treated as unavailable.', list: all.filter((v) => statusOf(v) === 'offline') },
    { label: 'Low fuel (< 55%)', desc: 'Usable for local runs only until refuelled.', list: all.filter((v) => statusOf(v) !== 'offline' && v.fuel < 55) },
  ];
  $('#readinessBody').innerHTML = buckets.map((b) => `
    <div>
      <div style="display:flex;align-items:baseline;gap:8px">
        <b style="font-size:13px">${b.label}</b>
        <span class="tiny" style="margin-left:auto">${b.list.length} vehicle${b.list.length === 1 ? '' : 's'}</span>
      </div>
      <div class="tiny" style="margin:2px 0 6px">${b.desc}</div>
      <div style="display:flex;gap:5px;flex-wrap:wrap">${b.list.length ? b.list.map((v) => `<span class="pill mute">${v.id}</span>`).join('') : '<span class="tiny">None</span>'}</div>
    </div>`).join('');
}

function assignFlow(vid) {
  const v = all.find((x) => x.id === vid);
  const open = [...s.requests].filter((r) => r.status !== 'delivered');
  open.sort((a, b) => ({ critical: 0, high: 1, medium: 2, low: 3 })[a.priority] - ({ critical: 0, high: 1, medium: 2, low: 3 })[b.priority]);

  openModal({
    kicker: 'ASSIGNMENT · SIMULATED DISPATCH',
    title: `Assign ${v.id} to a request`,
    text: `This only records the pairing in your session and writes an audit entry. No driver is contacted and no vehicle moves.`,
    summary: `<div class="summary-box">
      <div class="summary-row"><span>Vehicle</span><b>${v.id} · ${v.type}</b></div>
      <div class="summary-row"><span>Capacity</span><b>${v.capacity.toLocaleString('en-IN')} ${v.unit}</b></div>
      <div class="summary-row"><span>Hub</span><b>${v.hub}</b></div>
      <div class="field" style="margin-top:4px"><label for="assignReq">Relief request</label>
        <select id="assignReq">${open.map((r) => `<option value="${r.id}">${r.site} · ${r.priority}</option>`).join('')}</select>
      </div>
    </div>`,
    confirm: 'Record assignment',
    onConfirm: (m) => {
      const pick = document.getElementById('assignReq')?.value;
      const r = s.requests.find((x) => x.id === pick);
      s.assignments[v.id] = pick;
      save();
      log('Commander', `assigned ${v.id} (${v.type}) to ${r.site} · simulated`, 'ok');
      toast(`${v.id} → ${r.site}`);
      renderAll();
    },
  });
}

function renderAll() {
  renderStats();
  renderTable();
  renderReadiness();
}

$$('[data-status]').forEach((b) => b.addEventListener('click', () => {
  filter = b.dataset.status;
  $$('[data-status]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  renderTable();
}));

$('#q').addEventListener('input', (e) => { query = e.target.value; renderTable(); });
window.addEventListener('relay:state', renderTable);

renderAll();
