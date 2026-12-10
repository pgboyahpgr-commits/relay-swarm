/* agents.js — five specialist agents over live feeds, rules or Gemini */

import { $, $$, state, log, toast, openModal, nf, stampIST } from '../core.js';
import { CENTRE, HUBS, PRIORITY_META, ITEM_META, weather, route } from '../data.js';
import { pill } from '../ui.js';
import { needQty as needFor, usableStock, RESERVE } from '../alloc.js';
import { aiConfig, aiState, saveAiConfig, reason, AiError } from '../ai.js';

const ROLES = [
  { id: 'weather', icon: '☼', name: 'Weather analyst', rule: 'Field-safety flag from live conditions.' },
  { id: 'inventory', icon: '▤', name: 'Supply coordinator', rule: 'Need model vs stock, minus a reserve floor.' },
  { id: 'routing', icon: '⌁', name: 'Route planner', rule: 'Live OSRM road route from the nearest hub.' },
  { id: 'equity', icon: '◎', name: 'Equity monitor', rule: 'Ranks sites by people still uncovered.' },
  { id: 'commander', icon: '⌂', name: 'Commander coordinator', rule: 'Cannot approve. A human must.', hold: true },
];

const s = state();
let running = false;
let lastRun = null;

const needQty = (r, item) => needFor(r.people, item);
const line = (id) => s.stock.find((x) => x.id === id);

/* ------------------------------------------------------------------ engine */

function paintEngine() {
  const cfg = aiConfig();
  const st = aiState();
  const auto = cfg.model && (!cfg.key || cfg.enabled !== false);
  const seg = $('#engineSeg');
  if (seg) {
    const want = cfg.key && cfg.enabled !== false ? 'auto' : 'rules';
    seg.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.engine === want)));
  }
  const note = $('#engineNote');
  if (note) {
    note.textContent = st.enabled
      ? `${st.model} reasons over grounded data; arithmetic stays in code. Key ${st.keyHint}.`
      : 'Rule engine only — deterministic, no network model. Add a Gemini key to enable judgement.';
  }
  $$('[data-ai-state]').forEach((n) => {
    n.textContent = st.enabled ? `AI · ${st.model}` : 'Rules only';
    n.className = 'ai-badge ' + (st.enabled ? 'on' : 'off');
  });
  return st;
}

$('#engineSeg')?.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-engine]');
  if (!b) return;
  const cfg = aiConfig();
  if (b.dataset.engine === 'auto' && !cfg.key) {
    toast('No key stored yet', 'warn');
    window.location.href = '/settings';
    return;
  }
  saveAiConfig({ enabled: b.dataset.engine === 'auto' });
  paintEngine();
});

/* ---------------------------------------------------------------- render */

function renderRoster() {
  $('#roster').innerHTML = ROLES.map((r) => `
    <div class="agent">
      <span class="agent-ico" data-ico="${r.id}">${r.icon}</span>
      <div class="agent-body"><b>${r.name}</b><small>${r.rule}</small></div>
      <span class="pill ${r.hold ? 'mute' : 'ok'}" data-state="${r.id}" style="margin-left:auto">${r.hold ? 'Human' : 'Ready'}</span>
    </div>`).join('');
}

function renderSteps(steps) {
  $('#runLog').innerHTML = steps.map((st) => `
    <div class="step" data-state="${st.state}" data-step="${st.id}">
      <div class="step-rail"><span class="step-dot">${st.state === 'done' ? '✓' : st.state === 'hold' ? '⌂' : st.icon}</span></div>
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
  row.dataset.state = patch.state || 'run';
  row.querySelector('.step-dot').textContent = patch.state === 'done' ? '✓' : patch.state === 'hold' ? '⌂' : '·';
  row.querySelector('p').textContent = patch.text;
  row.querySelector('.meta').innerHTML = patch.meta || stampIST();
}

function agentState(id, label, tone) {
  const n = document.querySelector(`[data-state="${id}"]`);
  if (!n) return;
  n.textContent = label;
  n.className = 'pill ' + tone;
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** A meta line that names the engine that produced the step. */
const metaFor = (engine, detail) => engine === 'ai'
  ? `<span class="engine">${aiState().model}</span> ${detail}`
  : `<span class="engine rules">Rules</span> ${detail}`;

/**
 * Ask the model for a judgement field, falling back to the rule engine.
 * Returns { engine, value } and never throws at the caller.
 */
async function judge({ instruction, data, schema, fallback, pick }) {
  if (!aiState().enabled) return { engine: 'rules', value: fallback };
  try {
    const reply = await reason({ instruction, data, schema });
    const value = pick(reply);
    if (value == null || value === '') throw new AiError('Empty judgement field.', { code: 'bad-shape' });
    return { engine: 'ai', value, raw: reply };
  } catch (err) {
    noteAiFailure(err);
    return { engine: 'rules', value: fallback, error: err };
  }
}

let aiFailure = null;
function noteAiFailure(err) {
  aiFailure = err instanceof AiError ? err.message : 'The model call failed.';
}

/* ------------------------------------------------------------------- run */

async function run(kind) {
  if (running) return;
  running = true;
  aiFailure = null;
  paintEngine();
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

  const rationale = [];
  const engines = [];

  /* 1 · weather ---------------------------------------------------------- */
  setStep('weather', { state: 'run', text: 'Reading Open-Meteo current conditions…' });
  await wait(260);
  let wx = null;
  try {
    wx = await weather(CENTRE);
  } catch { wx = null; }

  if (wx) {
    const ruleFlag = (wx.rain ?? 0) >= 2 || (wx.gust ?? 0) >= 40 ? 'hold' : 'none';
    const judged = await judge({
      instruction: 'You are the weather analyst. Decide the field-safety flag for relief operations. '
        + 'flag must be "hold" if gusts are at or above 40 km/h or rain at or above 2 mm/h, "watch" if either is above half of those thresholds, otherwise "none". '
        + 'summary is one operational sentence for a commander. reason explains the flag.',
      data: {
        condition: wx.phrase, temp_c: Math.round(wx.temp), wind_kph: Math.round(wx.wind),
        gust_kph: Math.round(wx.gust ?? wx.wind), rain_mm: wx.rain ?? 0, source: 'Open-Meteo',
        thresholds: { hold_gust_kph: 40, hold_rain_mm: 2 },
      },
      schema: {
        type: 'OBJECT',
        properties: {
          flag: { type: 'STRING', enum: ['none', 'watch', 'hold'] },
          summary: { type: 'STRING' },
          reason: { type: 'STRING' },
        },
        required: ['flag', 'summary', 'reason'],
      },
      fallback: { flag: ruleFlag, summary: '', reason: '' },
      pick: (r) => (['none', 'watch', 'hold'].includes(r.flag) ? r : null),
    });

    const flag = judged.value.flag;
    const text = judged.engine === 'ai'
      ? `${judged.value.summary} ${judged.value.reason}`
      : `${wx.phrase}, ${Math.round(wx.temp)}°C, wind ${Math.round(wx.wind)} km/h with ${Math.round(wx.gust ?? wx.wind)} km/h gusts, ${wx.rain ?? 0} mm rain. ${flag === 'none' ? 'No automatic weather flag at this hour.' : 'Conditions raise a field-safety flag.'}`;

    setStep('weather', {
      state: 'done',
      text,
      meta: metaFor(judged.engine, `OPEN-METEO · ${String(wx.source).toUpperCase()} · FLAG ${flag.toUpperCase()}`),
    });
    agentState('weather', flag === 'none' ? 'Clear' : flag === 'watch' ? 'Watch' : 'Hold', flag === 'none' ? 'ok' : 'warn');
    engines.push(judged.engine);
    rationale.push(`${flag === 'none' ? 'No weather threshold crossed' : `Weather flag: ${flag}`} — ${wx.phrase.toLowerCase()}, ${Math.round(wx.temp)}°C, ${wx.rain ?? 0} mm rain, ${Math.round(wx.gust ?? wx.wind)} km/h gusts (Open-Meteo, read live).`);
  } else {
    setStep('weather', { state: 'done', text: 'Weather feed unavailable. The run continues, but no weather claim is made.', meta: metaFor('rules', 'FEED DOWN') });
    agentState('weather', 'Feed down', 'warn');
    rationale.push('Weather could not be read, so no weather claim is made anywhere in this plan.');
  }

  /* 2 · inventory -------------------------------------------------------- */
  setStep('inventory', { state: 'run', text: 'Comparing request needs against stock minus reserve…' });
  await wait(320);

  const open = s.requests.filter((r) => r.status !== 'approved');
  const shortfalls = [];
  const covered = open.map((r) => {
    const parts = r.needs.map((n) => {
      const need = needQty(r, n);
      const l = line(n);
      const usable = Math.floor(usableStock(l?.qty ?? 0, l?.par ?? 0));
      if (usable < need) shortfalls.push(`${ITEM_META[n]?.name || n} at ${r.site}`);
      return { item: n, label: ITEM_META[n]?.name || n, need, usable, short: Math.max(0, need - usable) };
    });
    const ratio = parts.reduce((a, p) => a + Math.min(1, p.usable / p.need), 0) / parts.length;
    return { ...r, parts, ratio };
  });

  const ruleSeverity = shortfalls.length === 0 ? 'ok' : shortfalls.length > 2 ? 'short' : 'tight';
  const invJudged = await judge({
    instruction: 'You are the supply coordinator. severity is "ok" if every open request can be met after the reserve floor, '
      + '"tight" if one or two lines fall short, "short" if three or more do. '
      + 'summary states the operational consequence in one or two sentences. headline_item names the single most critical commodity at risk, or "none".',
    data: {
      reserve_pct: Math.round(RESERVE * 100),
      sites: covered.map((r) => ({
        site: r.site, priority: r.priority, people: r.people,
        lines: r.parts.map((p) => ({ item: p.label, needed: p.need, usable: p.usable, short: p.short })),
      })),
      shortfall_count: shortfalls.length,
    },
    schema: {
      type: 'OBJECT',
      properties: {
        severity: { type: 'STRING', enum: ['ok', 'tight', 'short'] },
        summary: { type: 'STRING' },
        headline_item: { type: 'STRING' },
      },
      required: ['severity', 'summary', 'headline_item'],
    },
    fallback: { severity: ruleSeverity, summary: '', headline_item: 'none' },
    pick: (r) => (['ok', 'tight', 'short'].includes(r.severity) ? r : null),
  });

  const invText = invJudged.engine === 'ai'
    ? invJudged.value.summary
    : shortfalls.length
      ? `${shortfalls.length} shortfall${shortfalls.length === 1 ? '' : 's'} after reserve: ${shortfalls.slice(0, 4).join('; ')}${shortfalls.length > 4 ? '…' : ''}`
      : `Every open request can be met from on-hand stock above the ${Math.round(RESERVE * 100)}% reserve floor.`;

  setStep('inventory', {
    state: 'done',
    text: invText,
    meta: metaFor(invJudged.engine, `${covered.length} SITES · RESERVE ${Math.round(RESERVE * 100)}% · ${shortfalls.length} SHORT`),
  });
  agentState('inventory', shortfalls.length ? 'Short' : 'Done', shortfalls.length ? 'warn' : 'ok');
  engines.push(invJudged.engine);
  rationale.push(invJudged.engine === 'ai' && invJudged.value.headline_item && invJudged.value.headline_item !== 'none'
    ? `Inventory judgement flagged ${invJudged.value.headline_item} as the binding constraint, with ${shortfalls.length} line/site pairs below need after the reserve floor.`
    : shortfalls.length
      ? `Stock cannot cover everything: ${shortfalls.length} line/site pairs fall short, so allocation is capped and the shortfall is stated rather than hidden.`
      : 'Stock covers every open request after the reserve floor, so allocation is a distribution question rather than a scarcity one.');

  /* 3 · routing ---------------------------------------------------------- */
  setStep('routing', { state: 'run', text: 'Requesting a live OSRM road route…' });
  const order = { critical: 0, high: 1, medium: 2, low: 3 };
  const target = [...covered].sort((a, b) => order[a.priority] - order[b.priority])[0];
  const hub = HUBS.filter((h) => Math.hypot(h.ll[0] - target.ll[0], h.ll[1] - target.ll[1]) > 0.02)
    .reduce((best, h) => (Math.hypot(h.ll[0] - target.ll[0], h.ll[1] - target.ll[1]) < Math.hypot(best.ll[0] - target.ll[0], best.ll[1] - target.ll[1]) ? h : best), HUBS[0]);

  let road = null;
  await wait(240);
  try {
    road = await route(hub.ll, target.ll);
  } catch { road = null; }

  if (road) {
    const routeJudged = await judge({
      instruction: 'You are the route planner. summary describes this route for a commander in one sentence. '
        + 'caution states the single most important thing that this route estimate cannot tell us, in one short sentence. '
        + 'Do not claim the road is open or safe.',
      data: {
        from: hub.name, to: target.site, priority: target.priority,
        distance_km: Number(road.km.toFixed(1)), minutes: Math.round(road.min),
        knowledge: 'OSRM demo routing. Not closure-aware, no live traffic, no road-condition feed.',
        scenario: kind === 'bridge' ? 'Primary river corridor marked unavailable in this exercise.' : null,
      },
      schema: {
        type: 'OBJECT',
        properties: { summary: { type: 'STRING' }, caution: { type: 'STRING' } },
        required: ['summary', 'caution'],
      },
      fallback: { summary: '', caution: '' },
      pick: (r) => (r.summary ? r : null),
    });

    setStep('routing', {
      state: 'done',
      text: routeJudged.engine === 'ai'
        ? `${routeJudged.value.summary} ${routeJudged.value.caution}`
        : `${hub.name} → ${target.site}: ${road.km.toFixed(1)} km, about ${Math.round(road.min)} minutes on the OSRM road network.${kind === 'bridge' ? ' The scenario closure is layered on top of this geometry — verify it in the field.' : ''}`,
      meta: metaFor(routeJudged.engine, `OSRM · ${String(road.source).toUpperCase()} · ${road.km.toFixed(1)} KM`),
    });
    agentState('routing', 'Done', 'ok');
    engines.push(routeJudged.engine);
    rationale.push(`The road step used a real OSRM route of ${road.km.toFixed(1)} km (${Math.round(road.min)} min) from ${hub.name}. OSRM is closure-unaware, so a closure still needs a human check.`);
  } else {
    setStep('routing', { state: 'done', text: 'OSRM did not return a route. No distance or ETA is stated.', meta: metaFor('rules', 'OSRM UNAVAILABLE') });
    agentState('routing', 'No route', 'warn');
    rationale.push('Routing failed, so the plan carries no distance or ETA rather than an invented one.');
  }

  /* 4 · equity ----------------------------------------------------------- */
  setStep('equity', { state: 'run', text: 'Ranking sites by people still uncovered after stock…' });
  await wait(300);
  const ranked = covered
    .map((r) => ({ ...r, uncovered: Math.round(r.people * (1 - r.ratio)) }))
    .sort((a, b) => b.uncovered - a.uncovered);

  const eqJudged = await judge({
    instruction: 'You are the equity monitor. Explain which site should be served first and why, in one or two sentences. '
      + 'uncovered is an estimate of people still without aid after the stock that exists. '
      + 'Name the top site exactly as given. Do not invent headcounts.',
    data: {
      method: 'people x (1 - mean coverage after the reserve floor)',
      sites: ranked.map((r) => ({ site: r.site, priority: r.priority, people: r.people, uncovered: r.uncovered })),
    },
    schema: {
      type: 'OBJECT',
      properties: { top_site: { type: 'STRING' }, summary: { type: 'STRING' } },
      required: ['top_site', 'summary'],
    },
    fallback: {
      top_site: ranked[0].site,
      summary: `Highest unmet need first: ${ranked[0].site} (${ranked[0].uncovered.toLocaleString('en-IN')} people still uncovered). ${ranked.at(-1).site} is last at ${ranked.at(-1).uncovered.toLocaleString('en-IN')}.`,
    },
    pick: (r) => (r.summary ? r : null),
  });

  setStep('equity', {
    state: 'done',
    text: eqJudged.value.summary,
    meta: metaFor(eqJudged.engine, `${ranked.length} SITES RANKED`),
  });
  agentState('equity', 'Done', 'ok');
  engines.push(eqJudged.engine);
  rationale.push(`Equity ranks by people still uncovered after the stock that exists, not by who asked first or by tonnage: ${ranked[0].site} carries the largest gap. A commander can override this, and should, when a site has an unmeasured need.`);

  /* 5 · commander -------------------------------------------------------- */
  setStep('commander', { state: 'hold', text: 'Plan is built and waiting. It will not be dispatched without a human decision.', meta: metaFor('rules', 'HOLD · REQUIRES AUTHORISATION') });
  agentState('commander', 'Waiting', 'warn');

  /* summary -------------------------------------------------------------- */
  const aiCount = engines.filter((e) => e === 'ai').length;
  const engineLabel = aiCount === 0
    ? 'rule engine'
    : aiCount === engines.length
      ? `${aiState().model}`
      : `mixed (${aiCount}/${engines.length} AI)`;

  $('#rationale').innerHTML = rationale.map((p) => `<p>${p}</p>`).join('')
    + (aiFailure ? `<p class="note">Model calls failed (${aiFailure.replace(/\.$/, '')}). Those steps used the rule engine.</p>` : '')
    + `<p class="tiny">Engine: ${engineLabel}. Arithmetic never comes from a model; only judgement and wording can.</p>`;

  $('#runSummary').innerHTML = `${flood ? 'Flood' : 'Bridge'} exercise complete · ${ranked.length} sites ranked · ${shortfalls.length} shortfall${shortfalls.length === 1 ? '' : 's'} · held for authorisation`;
  $('#runState').innerHTML = '<i></i> held for approval';
  $('#runState').className = 'pill warn';
  $('#floodBtn').disabled = $('#bridgeBtn').disabled = false;
  $('#approveTop').disabled = false;

  lastRun = { kind, ranked, shortfalls, road, hub, target };
  log('Commander coordinator', `held the ${kind} plan for authorisation · ${ranked.length} sites ranked · ${engineLabel}`, 'warn');
  toast(`Exercise complete · ${engineLabel} · held for your authorisation`);

  running = false;
}

/* --------------------------------------------------------------- wiring */

$('#floodBtn').addEventListener('click', () => run('flood'));
$('#bridgeBtn').addEventListener('click', () => run('bridge'));

$('#approveTop').addEventListener('click', () => {
  if (!lastRun) return;
  const { ranked, road, hub } = lastRun;
  openModal({
    kicker: 'COMMANDER REVIEW',
    title: `Authorise the plan for ${ranked[0].site}?`,
    text: 'The allocation engine and the road route are shown in full on the dispatch page. Approval writes to the exercise ledger only.',
    summary: `<div class="summary-box">
      <div class="summary-row"><span>Top-ranked site</span><b>${ranked[0].site}</b></div>
      <div class="summary-row"><span>Priority</span><b>${PRIORITY_META[ranked[0].priority].label}</b></div>
      <div class="summary-row"><span>Route</span><b>${road ? `${road.km.toFixed(1)} km · ${Math.round(road.min)} min from ${hub.name}` : 'no route available'}</b></div>
      <div class="summary-row"><span>Engine</span><b>${aiState().enabled ? `${aiState().model} for judgement, code for arithmetic` : 'Deterministic rules over live feeds'}</b></div>
    </div>`,
    confirm: 'Open dispatch queue',
    onConfirm: () => { window.location.href = '/requests'; },
  });
});

paintEngine();
renderRoster();
renderSteps(blankSteps());
window.addEventListener('relay:state', renderRoster);
window.addEventListener('relay:ai', paintEngine);
