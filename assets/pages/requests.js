/* requests.js — queue, deterministic plan, human approval gate */

import { $, $$, state, save, log, toast, openModal, nf, stampIST } from '../core.js';
import { HUBS, PRIORITY_META, ITEM_META, requestPlan, route } from '../data.js';
import { pill, meter, stat } from '../ui.js';

/* scenario need model: units per person served */
const PER_PERSON = { water: 2, kits: 0.04, food: 0.5, shelter: 0.12, power: 0.02 };
/* reserve policy mirrors the Go engine: never take a line below 15% of par */
const RESERVE = 0.15;

const s = state();
let sort = 'priority';
let selected = null;
let plan = null;

const needQty = (r, item) => Math.max(1, Math.ceil(r.people * (PER_PERSON[item] || 0.05)));
const line = (id) => s.stock.find((x) => x.id === id);

function coverage(r) {
  const parts = r.needs.map((n) => {
    const need = needQty(r, n);
    const have = line(n)?.qty ?? 0;
    return { item: n, need, have, ratio: Math.min(1, have / need) };
  });
  const ratio = parts.reduce((a, p) => a + p.ratio, 0) / parts.length;
  return { parts, ratio };
}

function renderStats() {
  const open = s.requests.filter((r) => r.status !== 'approved');
  const people = open.reduce((a, r) => a + r.people, 0);
  const critical = open.filter((r) => r.priority === 'critical').length;
  const coverageMean = s.requests.reduce((a, r) => a + coverage(r).ratio, 0) / s.requests.length;
  $('#reqStats').innerHTML = [
    stat({ label: 'Open requests', value: String(open.length), foot: `${s.requests.length} total in the exercise`, provenance: 'Simulated' }),
    stat({ label: 'People affected', value: people.toLocaleString('en-IN'), foot: 'Scenario headcount across open sites', provenance: 'Simulated' }),
    stat({ label: 'Critical sites', value: String(critical), foot: 'Weighted first by the allocation engine', provenance: 'Rule-based' }),
    stat({ label: 'Stock coverage', value: `${Math.round(coverageMean * 100)}`, unit: '%', foot: 'Mean coverage of every request need against on-hand stock', provenance: 'Simulated' }),
  ].join('');
}

function renderTable() {
  const order = { critical: 0, high: 1, medium: 2, low: 3 };
  const rows = [...s.requests].sort((a, b) => {
    if (sort === 'people') return b.people - a.people;
    if (sort === 'status') return a.status === b.status ? 0 : a.status === 'open' ? -1 : 1;
    return order[a.priority] - order[b.priority] || b.people - a.people;
  });

  $('#reqBody').innerHTML = rows.map((r) => {
    const c = coverage(r);
    const tone = c.ratio >= 0.9 ? 'ok' : c.ratio >= 0.5 ? 'warn' : 'bad';
    return `<tr data-row="${r.id}" style="cursor:pointer" ${r.id === selected ? 'aria-selected="true"' : ''}>
      <td><span class="cell-main">${r.site}</span><span class="cell-sub">${r.sector}</span></td>
      <td>${r.needs.map((n) => ITEM_META[n]?.name || n).join(' + ')}</td>
      <td class="num">${r.people.toLocaleString('en-IN')}</td>
      <td>${pill(PRIORITY_META[r.priority].label, PRIORITY_META[r.priority].tone)}</td>
      <td style="min-width:118px">${pill(`${Math.round(c.ratio * 100)}%`, tone)}${meter(c.ratio * 100)}</td>
      <td>${pill(r.status === 'approved' ? 'Approved · simulated' : r.status === 'staged' ? 'Staged' : 'Open', r.status === 'approved' ? 'ok' : r.status === 'staged' ? 'info' : 'mute')}</td>
      <td><button class="btn sm ${r.id === selected ? 'primary' : ''}" type="button" data-select="${r.id}">${r.id === selected ? 'Selected' : 'Open'}</button></td>
    </tr>`;
  }).join('');

  $$('[data-select]').forEach((b) => b.addEventListener('click', (e) => {
    e.stopPropagation();
    selected = b.dataset.select;
    plan = null;
    renderAll();
    document.getElementById('detailPanel')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }));
  $$('[data-row]').forEach((tr) => tr.addEventListener('click', () => {
    selected = tr.dataset.row;
    plan = null;
    renderAll();
  }));
}

function renderDetail() {
  const r = s.requests.find((x) => x.id === selected);
  if (!r) return;
  const c = coverage(r);
  $('#detailTitle').textContent = r.site;
  $('#detailChip').textContent = PRIORITY_META[r.priority].label;
  $('#detailChip').className = 'chip ' + (r.priority === 'critical' ? 'sim' : 'plain');

  const rows = c.parts.map((p) => {
    const l = line(p.item);
    const after = Math.max(0, p.have - p.need);
    return `<div class="summary-row"><span>${ITEM_META[p.item]?.name || p.item} · ${nf(p.need)} ${l?.unit || ''}</span><b>${nf(p.have)} on hand${after === 0 && p.need > p.have ? ' · short' : ''}</b></div>`;
  }).join('');

  let planHtml = '';
  if (plan) {
    const aRows = plan.allocation.map((a) => {
      const meta = ITEM_META[a.item] || { name: a.item, unit: '' };
      return `<div class="summary-row"><span>${meta.name}</span><b>${nf(a.allocated)} / ${nf(a.requested)} ${meta.unit}${a.capped ? ' · capped' : ''}</b></div>`;
    }).join('');

    planHtml = `<div style="margin-top:14px;border-top:1px solid var(--line-soft);padding-top:12px">
      <div class="kicker">ALLOCATION · ${plan.engine === 'go' ? 'DETERMINISTIC GO ENGINE' : 'LOCAL RULE COPY'}</div>
      <div class="summary-box" style="margin-top:8px">${aRows}</div>
      <div class="kicker" style="margin-top:12px">DECISION LOG</div>
      <ol class="prose" style="padding-left:18px;margin-top:6px;display:grid;gap:4px">
        ${plan.decision_log.map((d) => `<li style="font-size:12.5px;color:var(--ink-2)">${d}</li>`).join('')}
      </ol>
      ${plan.risks?.length ? `<div class="note" style="margin-top:10px"><span>!</span><div>${plan.risks.map((x) => `<b>${x}</b>`).join('<br>')}</div></div>` : ''}
      <div class="kicker" style="margin-top:12px">ROAD ROUTE</div>
      <div class="summary-box" style="margin-top:6px">
        <div class="summary-row"><span>Geometry</span><b>${plan.route?.km ? `${plan.route.km.toFixed(1)} km · ${Math.round(plan.route.min)} min` : 'no distance returned'}</b></div>
        <div class="summary-row"><span>Source</span><b>${plan.route?.source || '—'}</b></div>
        <div class="summary-row"><span>Advisory</span><b style="max-width:60%;text-align:right;font-weight:600">${plan.route?.note || ''}</b></div>
      </div>
    </div>`;
  }

  $('#detailBody').innerHTML = `
    <div class="summary-box">
      <div class="summary-row"><span>Sector</span><b>${r.sector}</b></div>
      <div class="summary-row"><span>People awaiting aid</span><b>${r.people.toLocaleString('en-IN')}</b></div>
      <div class="summary-row"><span>Need</span><b>${r.needs.map((n) => ITEM_META[n]?.name).join(' + ')}</b></div>
      ${rows}
    </div>
    ${planHtml}`;

  $('#planBtn').disabled = false;
  $('#planBtn').textContent = plan ? 'Rebuild plan' : 'Build dispatch plan';
  $('#approveBtn').disabled = !plan || plan.approved === true || r.status === 'approved';
  $('#approveBtn').textContent = r.status === 'approved' ? 'Already approved · simulated' : 'Approve & dispatch';
  $('#planFoot').textContent = plan
    ? `Built ${plan.at}. Approval deducts stock from the exercise ledger only.`
    : 'The approval gate is deliberate: a human commander authorises every dispatch.';
}

/* --------------------------------------------- engine (API + local mirror) */

function localPlan(r) {
  const order = ['kits', 'water', 'food', 'shelter', 'power'];
  const cap = { critical: 1, high: 0.9, medium: 0.7, low: 0.5 }[r.priority] ?? 0.7;
  const items = [...r.needs].sort((a, b) => order.indexOf(a) - order.indexOf(b));
  const decision_log = [
    `Priority "${r.priority}" applies a ${Math.round(cap * 100)}% allocation ceiling before stock is considered.`,
    `Needs are evaluated in protection order: ${order.join(' → ')}.`,
  ];
  const allocation = [];
  const risks = [];
  items.forEach((id) => {
    const stock = line(id);
    const requested = needQty(r, id);
    if (!stock) {
      allocation.push({ item: id, requested, allocated: 0, capped: true });
      risks.push(`No stock record for ${id}; nothing allocated.`);
      return;
    }
    const usable = Math.max(0, stock.qty - stock.par * RESERVE);
    const target = Math.floor(requested * cap);
    const allocated = Math.max(0, Math.min(target, usable));
    allocation.push({ item: id, requested, allocated, capped: allocated < requested });
    decision_log.push(`${ITEM_META[id]?.name || id}: asked ${nf(requested)}, usable ${nf(Math.floor(usable))}, allocated ${nf(allocated)}${allocated < target ? ' (stock-limited)' : ''}.`);
    if (allocated < requested) risks.push(`Shortfall on ${ITEM_META[id]?.name || id}: ${nf(requested - allocated)} ${ITEM_META[id]?.unit || ''} unmet.`);
  });
  return {
    engine: 'local',
    at: stampIST(),
    allocation,
    decision_log,
    risks,
    notice: 'Deterministic allocation; validate field conditions and approve with a human commander.',
  };
}

async function buildPlan() {
  const r = s.requests.find((x) => x.id === selected);
  if (!r) return;
  const btn = $('#planBtn');
  btn.disabled = true;
  btn.textContent = 'Building plan…';

  const payload = {
    scenario: s.incident,
    priority: r.priority,
    destination: r.site,
    people: r.people,
    needs: r.needs.map((n) => ({ item: n, requested: needQty(r, n) })),
    stock: s.stock.map((x) => ({ item: x.id, qty: x.qty, par: x.par })),
  };

  let result;
  try {
    const api = await requestPlan(payload);
    result = { ...api, engine: 'go', at: stampIST() };
  } catch (err) {
    result = localPlan(r);
    result.notice = `Planning API unreachable (${err.message}). Showing the local copy of the same rules.`;
    toast('Planning API unreachable — local rule copy used', 'warn');
  }

  let road = null;
  const hub = HUBS.filter((h) => Math.hypot(h.ll[0] - r.ll[0], h.ll[1] - r.ll[1]) > 0.02).reduce((best, h) => (Math.hypot(h.ll[0] - r.ll[0], h.ll[1] - r.ll[1]) < Math.hypot(best.ll[0] - r.ll[0], best.ll[1] - r.ll[1]) ? h : best), HUBS[0]);
  try {
    const rr = await route(hub.ll, r.ll);
    road = { km: rr.km, min: rr.min, source: `OSRM · ${rr.source} · ${hub.name} → ${r.site}`, note: 'Public demo server. Closure-unaware; verify access before dispatch.' };
    plan = { ...result, route: road, hub: hub.name };
  } catch {
    plan = { ...result, route: { note: 'OSRM did not return a route. No estimate shown rather than a guess.' }, hub: hub.name };
  }

  btn.disabled = false;
  renderDetail();
  log('Route planner', `built a ${result.engine === 'go' ? 'Go-engine' : 'local'} plan for ${r.site}`, 'info');
}

function approve() {
  const r = s.requests.find((x) => x.id === selected);
  if (!r || !plan) return;
  const short = plan.allocation.filter((a) => a.allocated > 0).map((a) => `${ITEM_META[a.item]?.name}: ${nf(a.allocated)}`).join(' · ');
  openModal({
    kicker: 'COMMANDER AUTHORISATION',
    title: `Approve dispatch to ${r.site}?`,
    text: 'This is the only step that writes to the ledger. It deducts exercise stock and records your decision. No vehicle, driver or supplier is contacted.',
    summary: `<div class="summary-box">
      <div class="summary-row"><span>Site</span><b>${r.site} · ${r.sector}</b></div>
      <div class="summary-row"><span>People served</span><b>${r.people.toLocaleString('en-IN')}</b></div>
      <div class="summary-row"><span>Allocation</span><b style="max-width:62%;text-align:right">${short || 'nothing'}</b></div>
      <div class="summary-row"><span>Route</span><b>${plan.route?.km ? `${plan.route.km.toFixed(1)} km · ${Math.round(plan.route.min)} min` : 'no route'}</b></div>
    </div>`,
    confirm: 'Authorise dispatch',
    onConfirm: () => {
      plan.allocation.forEach((a) => {
        const l = line(a.item);
        if (l) l.qty = Math.max(0, l.qty - a.allocated);
      });
      r.status = 'approved';
      s.lastPlan = { request: r.id, at: new Date().toISOString(), allocation: plan.allocation };
      save();
      log('Commander', `authorised a simulated dispatch to ${r.site} (${plan.engine === 'go' ? 'Go engine' : 'local rules'})`, 'ok');
      toast('Dispatch authorised · exercise ledger updated');
      plan = { ...plan, approved: true };
      renderAll();
    },
  });
}

function renderAll() {
  renderStats();
  renderTable();
  if (selected) renderDetail();
}

$$('[data-sort]').forEach((b) => b.addEventListener('click', () => {
  sort = b.dataset.sort;
  $$('[data-sort]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  renderTable();
}));

$('#planBtn').addEventListener('click', buildPlan);
$('#approveBtn').addEventListener('click', approve);
window.addEventListener('relay:state', renderAll);

renderAll();
