/* map-page.js — full situational map */

import { $, $$, state, toast, setFeedState, stampIST, esc } from '../core.js';
import { CENTRE, RIVER_POINT, HUBS, PRIORITY_META, weather, river, riverBand, quakes, alerts, route, fleet, health } from '../data.js';
import { createMap } from '../map.js';
import { pill, chip, sparkline } from '../ui.js';

const map = createMap($('#mapHost'), { zoom: 10, scrollWheelZoom: true });
const s = state();

/* ---------------------------------------------------------------- layers */

map?.drawHubs(HUBS.map((h) => h.id));
map?.drawZone(CENTRE);
map?.drawRequests(s.requests);
map?.fit([...HUBS.map((h) => h.ll), ...s.requests.map((r) => r.ll)], 46);

$$('[data-style]').forEach((b) => b.addEventListener('click', () => {
  $$('[data-style]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  map?.setStyle(b.dataset.style);
}));

const layerButtons = $$('[data-layer]');
const applyLayers = () => layerButtons.forEach((b) => {
  const group = map?.layers[b.dataset.layer];
  if (!group) return;
  const on = b.getAttribute('aria-pressed') === 'true';
  const has = map.map.hasLayer(group);
  if (on && !has) group.addTo(map.map);
  if (!on && has) map.map.removeLayer(group);
});
layerButtons.forEach((b) => b.addEventListener('click', () => {
  b.setAttribute('aria-pressed', String(b.getAttribute('aria-pressed') !== 'true'));
  applyLayers();
}));
map?.drawTrucks(fleet(HUBS));
applyLayers();

/* ------------------------------------------------------------ route form */

const options = [
  ...HUBS.map((h) => ({ label: `Hub · ${h.name}`, ll: h.ll })),
  ...s.requests.map((r) => ({ label: `Request · ${r.site}`, ll: r.ll })),
];

const fromSel = $('#fromSel');
const toSel = $('#toSel');
const fill = (sel, def) => {
  sel.innerHTML = options.map((o, i) => `<option value="${i}">${o.label}</option>`).join('');
  sel.value = String(def);
};
fill(fromSel, 0);
fill(toSel, 3);

$('#plotBtn').addEventListener('click', async (e) => {
  const b = e.currentTarget;
  b.disabled = true;
  b.textContent = 'Requesting OSRM…';
  const from = options[Number(fromSel.value)];
  const to = options[Number(toSel.value)];
  try {
    const r = await route(from.ll, to.ll);
    map?.drawRoute(r.geometry, { from: from.ll, to: to.ll, color: '#2c7a58' });
    $('#routeSummary').textContent = `${r.km.toFixed(1)} km · ${Math.round(r.min)} min`;
    $('#routeMeta').textContent = `${from.label} → ${to.label} · ${r.source === 'proxy' ? 'via Relay proxy' : 'direct to OSRM'} · ${stampIST()}`;
    $('#routeDot').classList.add('on');
    toast(`Route plotted · ${r.km.toFixed(1)} km`);
  } catch {
    $('#routeSummary').textContent = 'Route unavailable';
    $('#routeMeta').textContent = 'OSRM did not return a route. Relay shows nothing rather than a fabricated estimate.';
    toast('OSRM did not return a route', 'warn');
  } finally {
    b.disabled = false;
    b.textContent = 'Plot route ↗';
  }
});

/* ------------------------------------------------------------- conditions */

async function loadConditions() {
  const results = await Promise.allSettled(HUBS.map((h) => weather(h.ll)));
  const grid = $('#wxGrid');
  grid.innerHTML = HUBS.map((h, i) => {
    const r = results[i];
    if (r.status !== 'fulfilled') {
      return `<div class="wx-cell"><small>${h.name}</small><b style="font-size:12px;color:var(--ink-3)">unavailable</b></div>`;
    }
    const w = r.value;
    return `<div class="wx-cell" title="${w.phrase} · ${stampIST(new Date(w.at))}">
      <small>${h.name}</small>
      <b>${Math.round(w.temp)}°C · ${w.phrase}</b>
      <div class="tiny">Wind ${Math.round(w.wind)} km/h · gust ${Math.round(w.gust ?? w.wind)}</div>
      <div class="tiny">Rain ${w.rain ?? 0} mm · RH ${Math.round(w.humidity ?? 0)}%</div>
    </div>`;
  }).join('');
  const ok = results.filter((r) => r.status === 'fulfilled').length;
  $('#condProv').textContent = ok === 3 ? 'Live' : `${ok}/3 live`;
  $('#condProv').className = 'chip ' + (ok === 3 ? 'live' : 'sim');
  setFeedState(ok, 4);
}

async function loadRiver() {
  try {
    const r = await river(RIVER_POINT);
    const band = riverBand(r.now);
    $('#riverPill').innerHTML = pill(band.label, band.tone);
    $('#riverChart').innerHTML = sparkline(r.series.map((x) => x.discharge), { colour: band.tone === 'bad' ? '#bf5347' : '#2c7a58', h: 54 });
    const first = r.series[0], last = r.series.at(-1);
    $('#riverNote').textContent = `Now ${Math.round(r.now ?? 0).toLocaleString('en-IN')} m³/s · 5-day peak ${Math.round(r.peak?.discharge ?? 0).toLocaleString('en-IN')} m³/s on ${r.peak?.date || '—'} · Open-Meteo Flood API (modelled river discharge, not an official flood warning).`;
    if (first && last && first.discharge && last.discharge > first.discharge * 1.2) {
      $('#riverNote').textContent += ' Rising trend over the forecast window.';
    }
  } catch {
    $('#riverPill').innerHTML = pill('unavailable', 'mute');
    $('#riverNote').textContent = 'River forecast unavailable. This is not evidence of safe conditions.';
  }
}

async function loadAir() {
  try {
    const { airQuality } = await import('../data.js');
    const a = await airQuality(CENTRE);
    const tone = a.aqi == null ? 'mute' : a.aqi < 40 ? 'ok' : a.aqi < 80 ? 'warn' : 'bad';
    $('#airPill').innerHTML = pill(`EAQI ${Math.round(a.aqi ?? 0)}`, tone);
    $('#airNote').textContent = `PM2.5 ${a.pm25 ?? '—'} µg/m³ · PM10 ${a.pm10 ?? '—'} µg/m³ · Open-Meteo Air Quality. Relevant for field teams working without respirators.`;
  } catch {
    $('#airPill').innerHTML = pill('unavailable', 'mute');
    $('#airNote').textContent = 'Air quality unavailable.';
  }
}

/* --------------------------------------------------------------- alerts */

async function loadQuakes() {
  try {
    const q = await quakes();
    map?.drawQuakes(q.list.filter((x) => x.mag >= 2.5));
  } catch { /* reported in source list */ }
}

async function loadAlerts() {
  try {
    const a = await alerts();
    map?.drawAlerts(a.list);
    const rows = a.list.slice(0, 12).map((x) => `
      <tr>
        <td><span class="cell-main">${esc(x.name)}</span><span class="cell-sub">${esc(x.severity || x.id)}</span></td>
        <td>${esc(x.typeLabel)}</td>
        <td>${pill(x.alert, x.alert === 'Red' ? 'bad' : x.alert === 'Orange' ? 'warn' : 'info')}</td>
        <td>${esc(x.country || '—')}</td>
        <td class="tiny">${x.from ? new Date(x.from).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }) : '—'}</td>
        <td>${/^https?:\/\//i.test(x.url || '') ? `<a class="btn sm ghost" href="${esc(x.url)}" target="_blank" rel="noopener noreferrer">Source ↗</a>` : ''}</td>
      </tr>`).join('');
    $('#alertBody').innerHTML = rows || '<tr><td colspan="6" class="tiny" style="padding:18px">No Orange or Red alerts returned right now.</td></tr>';
    $('#alertProv').textContent = 'Live';
  } catch {
    $('#alertBody').innerHTML = '<tr><td colspan="6" class="tiny" style="padding:18px">No alert returned — treat absence as unknown, not safe.</td></tr>';
    $('#alertProv').textContent = 'Offline';
    $('#alertProv').className = 'chip warn';
  }
}

/* ---------------------------------------------------------------- sources */

const SOURCES = [
  { name: 'OpenStreetMap tiles', note: 'Base map imagery', key: 'tiles' },
  { name: 'OSRM demo server', note: 'Road geometry and travel time', key: 'route' },
  { name: 'Open-Meteo forecast', note: 'Temperature, wind, rain', key: 'weather' },
  { name: 'Open-Meteo Flood', note: 'Modelled river discharge', key: 'flood' },
  { name: 'Open-Meteo Air Quality', note: 'PM2.5, PM10, EAQI', key: 'air' },
  { name: 'USGS earthquakes', note: 'Past 24 h, global', key: 'quakes' },
  { name: 'Disaster alerts', note: 'GDACS, fallback NASA EONET', key: 'alerts' },
];

function renderSources() {
  const h = health();
  $('#sourceList').innerHTML = SOURCES.map((src) => {
    const key = src.key;
    const entry = key ? h.detail[key] : null;
    const ok = entry ? entry.ok : null;
    const state = ok === false ? 'down' : ok === true ? 'live' : entry ? 'checking' : 'idle';
    return `<div class="feed-item">
      <i class="feed-dot ${ok === false ? 'red' : ok ? '' : 'blue'}">${ok === false ? '×' : ok ? '✓' : '·'}</i>
      <div><p><b>${src.name}</b></p><small>${src.note}${entry && entry.source !== 'requesting' ? ` · ${entry.source}` : ''}</small></div>
      <span style="margin-left:auto">${pill(state, ok === false ? 'bad' : ok ? 'ok' : entry ? 'info' : 'mute')}</span>
    </div>`;
  }).join('');
}

window.addEventListener('relay:feeds', renderSources);

/* ------------------------------------------------------------------ boot */

renderSources();
loadConditions();
loadRiver();
loadAir();
loadQuakes();
loadAlerts().then(renderSources);

$('#refresh').addEventListener('click', async () => {
  toast('Re-querying all live sources');
  await Promise.allSettled([loadConditions(), loadRiver(), loadAir(), loadQuakes(), loadAlerts()]);
  renderSources();
});

window.addEventListener('relay:state', () => map?.drawRequests(state().requests));
