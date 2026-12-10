/* agents.js — deterministic scenario run over live feeds */

import { $, $$, state, log, toast, openModal, nf, stampIST } from '../core.js';
import { CENTRE, HUBS, PRIORITY_META, ITEM_META, weather, route } from '../data.js';
import { pill } from '../ui.js';

const ROLES = [
  { id: 'weather', icon: '☼', name: 'Weather analyst', rule: 'Open-Meteo current conditions at the response area.' },
  { id: 'inventory', icon: '▤', name: 'Supply coordinator', rule: 'Need model vs stock, minus a 15% reserve floor.' },
  { id: 'routing', icon: '⌁', name: 'Route planner', rule: 'Live OSRM road route from the nearest hub.' },
  { id: 'equity', icon: '◎', name: 'Equity monitor', rule: 'Ranks sites by people served per unit allocated.' },
  { id: 'commander', icon: '⌂', name: 'Commander coordinator', rule: 'Cannot approve. A human must.', hold: true },
];

const PER_PERSON = { water: 2, kits: 0.04, food: 0.5, shelter: 0.12, power: 0.02 };
const s = state();
let running = false;
let lastRun = null;

const needQty = (r, item) => Math.max(1, Math.ceil(r.people * (PER_PERSON[item] || 0.05)));
const line = (id) => s.stock.find((x) => x.id === id);

function renderRoster() {
  $('#roster').innerHTML = ROLES.map((r) => `
    <div class="agent">
      <span class="agent-ico" data-ico="${r.id}">${r.icon}</span>
      <div class="agent-body"><b>${r.name}</b><small>${r.rule}</small></div>
      <span class="pill ${r.hold ? 'mute' : 'ok'}" data-state="${r.id}">${r.hold ? 'Human' : 'Ready'}</span>
    </div>`).join('');
}

function renderSteps(steps) {
  $('#runLog').innerHTML = steps.map((st) => `
    <div class="step" data-state="${st.state}" data-step="${st.id}">
      <div class="step-rail"><span class="step-dot">${st.state === 'done' ? '✓' : st.state === 'hold' ? '⌂' : st.state === 'run' ? '·' : st.icon}</span></div>
      <div class="step-body">
        <b>${st.name}</b>
        <p>${st.text}</p>
        <span class="meta">${st.meta || ''}</span>
      </div>
    </div>`).join('');
}

function blankSteps() {
  return ROLES.map((r) => ({ id: r.id, icon: r.icon, name: r.name, text: 'Waiting for the exercise to start.', state: 'idle', meta: '' }));
}

function setStep(id, patch) {
  const row = document.querySelector(`[data-step="${id}"]`);
  if (!row) return;
  const name = row.querySelector('b').textContent;
  const icon = ROLES.find((r) => r.id === id)?.icon || '';
  row.dataset.state = patch.state || 'run';
  row.querySelector('.step-dot').textContent = patch.state === 'done' ? '✓' : patch.state === 'hold' ? '⌂' : '·';
  row.querySelector('p').textContent = patch.text;
  row.querySelector('.meta').textContent = patch.meta || stampIST();
}

function agentState(id, label, tone) {
  const n = document.querySelector(`[data-state="${id}"]`);
  if (!n) return;
  n.textContent = label;
  n.className = 'pill ' + tone;
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function run(kind) {
  if (running) return;
  running = true;
  s.incident = kind;
  const flood = kind === 'flood';

  $('#runTitle').textContent = flood ? 'Flood escalation · Krishna basin' : 'Bridge outage · Krishna basin';
  $('#runDesc').textContent = flood
    ? 'Simulated flash flooding near Vijayawada. Live weather, river and route data are read for real; the incident itself is an exercise injection.'
    : 'Simulated loss of the primary river corridor. The route step asks OSRM for a real alternative geometry; the closure itself is an exercise injection.';
  $('#runState').innerHTML = '<i></i> running';
  $('#runState').className = 'pill info';
  $('#floodBtn').disabled = $('#bridgeBtn').disabled = true;
  $('#approveTop').disabled = true;

  renderSteps(blankSteps());
  ROLES.forEach((r) => agentState(r.id, r.hold ? 'Human' : 'Working', r.hold ? 'mute' : 'info'));

  const steps = [];
  const rationale = [];

  /* 1 · weather ------------------------------------------------------------ */
  setStep('weather', { state: 'run', text: 'Reading Open-Meteo current conditions…' });
  await wait(320);
  try {
    const w = await weather(CENTRE);
    const risk = (w.rain ?? 0) >= 2 || (w.gust ?? 0) >= 40;
    setStep('weather', {
      state: 'done',
      text: `${w.phrase}, ${Math.round(w.temp)}°C, wind ${Math.round(w.wind)} km/h with ${Math.round(w.gust ?? w.wind)} km/h gusts, ${w.rain ?? 0} mm rain. ${risk ? 'Conditions raise a field-safety flag.' : 'No automatic weather flag at this hour.'}`,
      meta: `OPEN-METEO · ${w.source.toUpperCase()} · ${w.at || ''}`,
    });
    agentState('weather', 'Done', 'ok');
    steps.push({ ok: true });
    rationale.push(`Weather was read live: ${w.phrase.toLowerCase()}, ${Math.round(w.temp)}°C, ${w.rain ?? 0} mm rain. ${risk ? 'Gusts or rain cross the field-safety threshold, so the plan keeps water operations land-based.' : 'No threshold crossed, so no weather hold was raised.'}`);
  } catch {
    setStep('weather', { state: 'done', text: 'Weather feed unavailable. The run continues, but no weather claim is made.', meta: 'FEED DOWN' });
    agentState('weather', 'Feed down', 'warn');
    rationale.push('Weather could not be read, so no weather claim is made anywhere in this plan.');
  }

  /* 2 · inventory ---------------------------------------------------------- */
  setStep('inventory', { state: 'run', text: 'Comparing request needs against stock minus reserve…' });
  await wait(380);
  const open = [...s.requests].filter((r) => r.status !== 'approved');
  const shortfalls = [];
  const covered = open.map((r) => {
    const parts = r.needs.map((n) => {
      const need = needQty(r, n);
      const l = line(n);
      const usable = Math.max(0, (l?.qty ?? 0) - (l?.par ?? 0) * 0.15);
      if (usable < need) shortfalls.push(`${ITEM_META[n]?.name || n} at ${r.site}`);
      return { n, need, usable };
    });
    const ratio = parts.reduce((a, p) => a + Math.min(1, p.usable / p.need), 0) / parts.length;
    return { ...r, ratio };
  });
  setStep('inventory', {
    state: 'done',
    text: shortfalls.length
      ? `${shortfalls.length} shortfall${shortfalls.length === 1 ? '' : 's'} after reserve: ${shortfalls.slice(0, 4).join('; ')}${shortfalls.length > 4 ? '…' : ''}`
      : 'Every open request can be met from on-hand stock above the 15% reserve floor.',
    meta: `${s.stock.length} STOCK LINES · RESERVE 15%`,
  });
  agentState('inventory', shortfalls.length ? 'Short' : 'Done', shortfalls.length ? 'warn' : 'ok');
  rationale.push(shortfalls.length ? `Stock cannot cover everything: ${shortfalls.length} line/site pairs fall short, so allocation is capped and the shortfall is stated rather than hidden.` : 'Stock covers every open request after the reserve floor, so allocation is a distribution question rather than a scarcity one.');

  /* 3 · routing ------------------------------------------------------------ */
  setStep('routing', { state: 'run', text: 'Requesting a live OSRM road route…' });
  const target = covered.sort((a, b) => ({ critical: 0, high: 1, medium: 2, low: 3 }[a.priority] - { critical: 0, high: 1, medium: 2, low: 3 }[b.priority]))[0];
  const hub = HUBS.filter((h) => Math.hypot(h.ll[0] - target.ll[0], h.ll[1] - target.ll[1]) > 0.02).reduce((best, h) => (Math.hypot(h.ll[0] - target.ll[0], h.ll[1] - target.ll[1]) < Math.hypot(best.ll[0] - target.ll[0], best.ll[1] - target.ll[1]) ? h : best), HUBS[0]);
  let road = null;
  await wait(300);
  try {
    road = await route(hub.ll, target.ll);
    setStep('routing', {
      state: 'done',
      text: `${hub.name} → ${target.site}: ${road.km.toFixed(1)} km, about ${Math.round(road.min)} minutes on the OSRM road network.${kind === 'bridge' ? ' The scenario closure is layered on top of this geometry — verify it in the field.' : ''}`,
      meta: `OSRM · ${road.source.toUpperCase()}`,
    });
    agentState('routing', 'Done', 'ok');
    rationale.push(`The road step used a real OSRM route of ${road.km.toFixed(1)} km (${Math.round(road.min)} min) from ${hub.name}. OSRM is closure-unaware, so a closure still needs a human check.`);
  } catch {
    setStep('routing', { state: 'done', text: 'OSRM did not return a route. No distance or ETA is stated.', meta: 'OSRM UNAVAILABLE' });
    agentState('routing', 'No route', 'warn');
    rationale.push('Routing failed, so the plan carries no distance or ETA rather than an invented one.');
  }

  /* 4 · equity ------------------------------------------------------------- */
  setStep('equity', { state: 'run', text: 'Ranking sites by people still uncovered after stock…' });
  await wait(340);
  const ranked = covered.map((r) => ({
    ...r,
    uncovered: Math.round(r.people * (1 - r.ratio)),
  })).sort((a, b) => b.uncovered - a.uncovered);
  setStep('equity', {
    state: 'done',
    text: `Highest unmet need first: ${ranked[0].site} (${ranked[0].uncovered.toLocaleString('en-IN')} people still uncovered). ${ranked.at(-1).site} is last at ${ranked.at(-1).uncovered.toLocaleString('en-IN')}.`,
    meta: `${ranked.length} SITES RANKED`,
  });
  agentState('equity', 'Done', 'ok');
  rationale.push(`Equity ranks by people still uncovered after the stock that exists, not by who asked first or by tonnage: ${ranked[0].site} carries the largest gap. A commander can override this, and should, when a site has an unmeasured need.`);

  /* 5 · commander ---------------------------------------------------------- */
  setStep('commander', { state: 'hold', text: 'Plan is built and waiting. It will not be dispatched without a human decision.', meta: 'HOLD · REQUIRES AUTHORISATION' });
  agentState('commander', 'Waiting', 'warn');

  $('#rationale').innerHTML = rationale.map((p) => `<p>${p}</p>`).join('');
  $('#runSummary').innerHTML = `${flood ? 'Flood' : 'Bridge'} exercise complete · ${ranked.length} sites ranked · ${shortfalls.length} shortfall${shortfalls.length === 1 ? '' : 's'} · held for authorisation`;
  $('#runState').innerHTML = '<i></i> held for approval';
  $('#runState').className = 'pill warn';
  $('#floodBtn').disabled = $('#bridgeBtn').disabled = false;
  $('#approveTop').disabled = false;

  lastRun = { kind, ranked, shortfalls, road, hub, target };
  log('Commander coordinator', `held the ${kind} plan for authorisation · ${ranked.length} sites ranked`, 'warn');
  toast('Exercise complete · plan held for your authorisation');

  running = false;
}

$('#floodBtn').addEventListener('click', () => run('flood'));
$('#bridgeBtn').addEventListener('click', () => run('bridge'));

$('#approveTop').addEventListener('click', () => {
  if (!lastRun) return;
  const { ranked, target, road, hub } = lastRun;
  openModal({
    kicker: 'COMMANDER REVIEW',
    title: `Authorise the plan for ${target.site}?`,
    text: 'The allocation engine and the road route are shown in full on the dispatch page. Approval writes to the exercise ledger only.',
    summary: `<div class="summary-box">
      <div class="summary-row"><span>Top-ranked site</span><b>${ranked[0].site}</b></div>
      <div class="summary-row"><span>Priority</span><b>${PRIORITY_META[ranked[0].priority].label}</b></div>
      <div class="summary-row"><span>Route</span><b>${road ? `${road.km.toFixed(1)} km · ${Math.round(road.min)} min from ${hub.name}` : 'no route available'}</b></div>
      <div class="summary-row"><span>Engine</span><b>Deterministic rules over live feeds</b></div>
    </div>`,
    confirm: 'Open dispatch queue',
    onConfirm: () => { window.location.href = '/requests'; },
  });
});

renderRoster();
renderSteps(blankSteps());
window.addEventListener('relay:state', renderRoster);
