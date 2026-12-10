/* reports.js — sitrep assembly from live feeds + exercise ledger */

import { $, state, stampIST, toast, renderFeed, nf, log } from '../core.js';
import { CENTRE, RIVER_POINT, weather, river, riverBand, quakes, alerts, health } from '../data.js';
import { pill, stat } from '../ui.js';

const s = state();
let lastMd = '';
let lastJson = null;

const SOURCES = [
  ['OpenStreetMap', 'Base tiles', 'tiles'],
  ['OSRM', 'Road geometry and travel time', 'route'],
  ['Open-Meteo forecast', 'Temperature, wind, rain', 'weather'],
  ['Open-Meteo Flood', 'Modelled river discharge', 'flood'],
  ['Open-Meteo Air Quality', 'PM2.5 / EAQI', 'air'],
  ['USGS', 'Past 24 h earthquakes', 'quakes'],
  ['Disaster alerts', 'GDACS, fallback NASA EONET', 'alerts'],
];

function renderSources() {
  const h = health();
  $('#sourceList').innerHTML = SOURCES.map(([name, note, key]) => {
    const e = h.detail[key];
    const ok = e ? e.ok : null;
    const state = ok === false ? 'down' : ok === true ? 'live' : e ? 'checking' : 'idle';
    return `<div class="feed-item">
      <i class="feed-dot ${ok === false ? 'red' : ok ? '' : 'blue'}">${ok === false ? '×' : ok ? '✓' : '·'}</i>
      <div><p><b>${name}</b></p><small>${note}</small></div>
      <span style="margin-left:auto">${pill(state, ok === false ? 'bad' : ok ? 'ok' : e ? 'info' : 'mute')}</span>
    </div>`;
  }).join('');
}

function renderLedger() {
  const approved = s.requests.filter((r) => r.status === 'approved').length;
  const low = s.stock.filter((l) => l.qty < l.par * 0.45).length;
  const units = s.stock.reduce((a, l) => a + l.qty, 0);
  $('#ledger').innerHTML = [
    stat({ label: 'Approved dispatches', value: String(approved), foot: 'Recorded in this browser session', provenance: 'Simulated' }),
    stat({ label: 'Low stock lines', value: String(low), foot: 'Below 45% of par level', provenance: 'Simulated' }),
    stat({ label: 'Units on hand', value: nf(units), foot: 'All five commodity classes', provenance: 'Simulated' }),
  ].join('');
}

async function generate() {
  const btn = $('#genBtn');
  btn.disabled = true;
  btn.textContent = 'Assembling…';
  $('#sitrepState').textContent = 'Reading feeds';
  $('#sitrepState').className = 'pill info';

  const [w, r, q, a] = await Promise.allSettled([weather(CENTRE), river(RIVER_POINT), quakes(), alerts()]);
  const at = stampIST();
  const lines = [];
  const open = s.requests.filter((x) => x.status !== 'approved');
  const people = open.reduce((n, x) => n + x.people, 0);

  lines.push(`# Relay situation report — Krishna basin exercise`);
  lines.push(``);
  lines.push(`Generated ${at} · classification: EXERCISE / NOT FOR OPERATIONAL USE`);
  lines.push(``);
  lines.push(`## Incident`);
  lines.push(`- Exercise type: ${s.incident === 'bridge' ? 'Bridge outage (simulated)' : 'Flood response (simulated)'}`);
  lines.push(`- Response area: ${CENTRE[0]} N, ${CENTRE[1]} E · Andhra Pradesh`);
  lines.push(`- Open request sites: ${open.length} · people awaiting aid (scenario): ${nf(people)}`);
  lines.push(``);
  lines.push(`## Live conditions (public feeds)`);
  if (w.status === 'fulfilled') {
    lines.push(`- Weather: ${w.value.phrase}, ${Math.round(w.value.temp)}°C, wind ${Math.round(w.value.wind)} km/h, gusts ${Math.round(w.value.gust ?? w.value.wind)} km/h, rain ${w.value.rain ?? 0} mm — Open-Meteo, source ${w.value.source}.`);
  } else {
    lines.push(`- Weather: unavailable. No claim is made.`);
  }
  if (r.status === 'fulfilled') {
    const band = riverBand(r.value.now);
    lines.push(`- River discharge: ${Math.round(r.value.now ?? 0)} m³/s (${band.label}), 5-day peak ${Math.round(r.value.peak?.discharge ?? 0)} m³/s on ${r.value.peak?.date || '—'} — Open-Meteo Flood API (modelled, not an official warning).`);
  } else {
    lines.push(`- River discharge: unavailable. No claim is made.`);
  }
  if (q.status === 'fulfilled') {
    const near = q.value.list.filter((x) => Math.hypot(x.ll[0] - CENTRE[0], x.ll[1] - CENTRE[1]) < 5.4 && x.mag >= 2.5);
    lines.push(`- Seismicity: ${near.length ? `${near.length} M2.5+ event(s) within ~600 km in the past 24 h (USGS).` : 'no M2.5+ event within ~600 km in the past 24 h (USGS). Not a clearance.'}`);
  } else {
    lines.push(`- Seismicity: feed unavailable.`);
  }
  if (a.status === 'fulfilled') {
    const regional = a.value.list.filter((x) => x.ll[0] > 8 && x.ll[0] < 24 && x.ll[1] > 76 && x.ll[1] < 92);
    lines.push(`- Disaster alerts${a.value.provider ? ` (${a.value.provider})` : ''}: ${regional.length ? regional.slice(0, 3).map((x) => `${x.alert} ${x.typeLabel.toLowerCase()} ${x.name}`).join('; ') : 'no Orange/Red alerts within the India window right now.'}`);
  } else {
    lines.push(`- Disaster alerts: feed unavailable.`);
  }
  lines.push(``);
  lines.push(`## Allocation and approvals (exercise state)`);
  if (!s.requests.some((x) => x.status === 'approved')) {
    lines.push(`- No dispatch has been authorised in this session.`);
  } else {
    s.requests.filter((x) => x.status === 'approved').forEach((x) => {
      lines.push(`- Authorised: ${x.site} (${x.sector}) · ${nf(x.people)} people · priority ${x.priority}.`);
    });
  }
  lines.push(``);
  lines.push(`## Stock position`);
  s.stock.forEach((l) => {
    const pct = Math.round((l.qty / l.par) * 100);
    lines.push(`- ${l.name}: ${nf(l.qty)} ${l.unit} (${pct}% of par) at ${l.hub}${pct < 45 ? ' — BELOW REORDER POINT' : ''}.`);
  });
  lines.push(``);
  lines.push(`## Audit trail`);
  s.activity.slice(0, 12).forEach((x) => lines.push(`- ${stampIST(new Date(x.at))} — ${x.who}: ${x.what}`));
  lines.push(``);
  lines.push(`## What is live and what is simulated`);
  lines.push(`Live: OpenStreetMap tiles, OSRM road geometry and travel time, Open-Meteo weather, modelled river discharge and air quality, USGS seismicity, GDACS / NASA EONET alerts.`);
  lines.push(`Simulated: the incident itself, request sites, headcounts, inventory, fleet, drivers, delivery status and the allocation engine's stock figures.`);
  lines.push(``);
  lines.push(`## Limitations`);
  lines.push(`- OSRM is not closure-aware and is not a safety router.`);
  lines.push(`- Open-Meteo river discharge is a model, not an official flood warning.`);
  lines.push(`- GDACS, NASA EONET and USGS are global public feeds; absence of an alert is not evidence of safety.`);
  lines.push(`- No SMS, AIS, telematics, warehouse or finance system is connected.`);
  lines.push(`- Human verification and command approval are required before any real dispatch.`);
  lines.push(``);

  lastMd = lines.join('\n');
  lastJson = {
    generated_at: new Date().toISOString(),
    classification: 'exercise / not for operational use',
    incident: s.incident,
    centre: CENTRE,
    live: {
      weather: w.status === 'fulfilled' ? w.value : null,
      river: r.status === 'fulfilled' ? r.value : null,
      quakes: q.status === 'fulfilled' ? q.value.list.length : null,
      alerts: a.status === 'fulfilled' ? a.value.list.length : null,
    },
    requests: s.requests,
    stock: s.stock,
    activity: s.activity,
  };

  $('#sitrepOut').textContent = lastMd;
  $('#sitreptitle').textContent = `Krishna basin · ${s.incident === 'bridge' ? 'bridge outage' : 'flood response'}`;
  $('#sitrepState').textContent = 'Generated';
  $('#sitrepState').className = 'pill ok';
  btn.disabled = false;
  btn.textContent = 'Regenerate sitrep';
  log('Commander', 'generated a situation report from live feeds and the exercise ledger', 'ok');
  toast('Sitrep generated');
}

function download(name, text, type) {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

$('#genBtn').addEventListener('click', generate);
$('#copyBtn').addEventListener('click', async () => {
  if (!lastMd) { toast('Generate a sitrep first', 'warn'); return; }
  try { await navigator.clipboard.writeText(lastMd); toast('Sitrep copied to clipboard'); }
  catch { toast('Clipboard blocked by the browser', 'warn'); }
});
$('#printBtn').addEventListener('click', () => window.print());
$('#downloadMd').addEventListener('click', () => {
  if (!lastMd) { toast('Generate a sitrep first', 'warn'); return; }
  download(`relay-sitrep-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '')}.md`, lastMd, 'text/markdown');
});
$('#downloadJson').addEventListener('click', () => {
  if (!lastJson) { toast('Generate a sitrep first', 'warn'); return; }
  download(`relay-sitrep-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '')}.json`, JSON.stringify(lastJson, null, 2), 'application/json');
});

window.addEventListener('relay:feeds', renderSources);
window.addEventListener('relay:state', renderLedger);

renderSources();
renderLedger();
renderFeed($('#auditFeed'), 40);
