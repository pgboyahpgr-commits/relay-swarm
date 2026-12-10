/* overview.js — command centre */

import { $, $$, state, log, toast, setFeedState, stampIST } from '../core.js';
import { CENTRE, RIVER_POINT, HUBS, PRIORITY_META, ITEM_META, weather, river, riverBand, quakes, alerts, route, fleet, STATUS_META } from '../data.js';
import { createMap } from '../map.js';
import { pill, chip, meter, stat } from '../ui.js';

const AGENTS = [
  { id: 'weather', icon: '☼', name: 'Weather analyst', task: 'Reads live weather + river discharge at the response area.' },
  { id: 'inventory', icon: '▤', name: 'Supply coordinator', task: 'Checks scenario stock against par levels and request needs.' },
  { id: 'routing', icon: '⌁', name: 'Route planner', task: 'Requests a real OSRM road route and reports distance and time.' },
  { id: 'equity', icon: '◎', name: 'Equity monitor', task: 'Weights critical need: people served per unit allocated.' },
  { id: 'commander', icon: '⌂', name: 'Commander coordinator', task: 'Cannot approve. Waits for a human decision.' },
];

const VALUE = { water: 40, kits: 1200, food: 600, shelter: 450, power: 800 };

const map = createMap($('#mapHost'), { zoom: 10 });

/* ------------------------------------------------------------ rendering */

function renderStats() {
  const s = state();
  const ready = fleet(HUBS).filter((v) => v.status === 'ready').length;
  const total = fleet(HUBS).length;
  const people = s.requests.filter((r) => r.status !== 'delivered').reduce((a, r) => a + r.people, 0);
  const missions = s.requests.filter((r) => r.status === 'approved').length + 8;
  const aid = s.stock.reduce((a, it) => a + it.qty * (VALUE[it.id] || 0), 0);

  $('#statGrid').innerHTML = [
    stat({ label: 'Active missions', value: String(missions).padStart(2, '0'), foot: 'Scenario baseline · no live fleet tasking', provenance: 'Simulated', chipKind: 'sim' }),
    stat({ label: 'People awaiting aid', value: people.toLocaleString('en-IN'), foot: `${s.requests.length} request sites · scenario counts`, provenance: 'Simulated', chipKind: 'sim' }),
    stat({ label: 'Fleet readiness', value: `${Math.round((ready / total) * 100)}`, unit: '%', foot: `${ready} of ${total} vehicles marked ready · GPS not connected`, provenance: 'Simulated', chipKind: 'sim' }),
    stat({ label: 'Aid value on hand', value: `₹${(aid / 1e7).toFixed(2)}`, unit: 'Cr', foot: 'Scenario unit costs · no finance feed', provenance: 'Simulated', chipKind: 'sim' }),
  ].join('');
}

function renderAgents() {
  $('#agentList').innerHTML = AGENTS.map((a) => `
    <div class="agent">
      <span class="agent-ico" data-ico="${a.id}">${a.icon}</span>
      <div class="agent-body"><b>${a.name}</b><small data-task="${a.id}">${a.task}</small></div>
      <span class="pill ${a.id === 'commander' ? 'mute' : 'ok'}" data-state="${a.id}">${a.id === 'commander' ? 'Human' : 'Ready'}</span>
    </div>`).join('');
}

function renderSupplies() {
  const s = state();
  $('#supplyList').innerHTML = s.stock.slice(0, 4).map((it) => {
    const pct = (it.qty / it.par) * 100;
    const tone = pct < 20 ? 'bad' : pct < 45 ? 'warn' : 'ok';
    return `<div style="padding:12px 17px;border-bottom:1px solid var(--line-soft)">
      <div style="display:flex;align-items:baseline;gap:10px;margin-bottom:6px">
        <b style="font-size:13px">${it.name}</b>
        <span class="tiny" style="margin-left:auto">${it.qty.toLocaleString('en-IN')} / ${it.par.toLocaleString('en-IN')} ${it.unit}</span>
        ${pill(`${Math.round(pct)}%`, tone)}
      </div>
      ${meter(pct)}
      <div class="tiny" style="margin-top:5px">${it.hub} · ${it.km} km from response area</div>
    </div>`;
  }).join('');
}

function renderRequests() {
  const order = { critical: 0, high: 1, medium: 2, low: 3 };
  const s = state();
  const rows = [...s.requests].sort((a, b) => order[a.priority] - order[b.priority]).slice(0, 4);
  $('#reqBody').innerHTML = rows.map((r) => `
    <tr>
      <td><span class="cell-main">${r.site}</span><span class="cell-sub">${r.sector} · ${r.people.toLocaleString('en-IN')} people</span></td>
      <td>${r.needs.map((n) => ITEM_META[n]?.name || n).join(' + ')}</td>
      <td>${pill(PRIORITY_META[r.priority].label, PRIORITY_META[r.priority].tone)}</td>
      <td>${pill(r.status === 'approved' ? 'Approved · simulated' : r.status === 'staged' ? 'Staged' : 'Scenario open', r.status === 'approved' ? 'ok' : r.status === 'staged' ? 'info' : 'mute')}</td>
    </tr>`).join('');
}

/* ---------------------------------------------------------------- live */

async function loadLive({ quiet = false } = {}) {
  const watchText = $('#watchText');
  const watchStatus = $('#watchStatus');
  if (!quiet) {
    watchText.textContent = 'Reading disaster alerts, USGS, Open-Meteo river and weather feeds…';
    watchStatus.textContent = 'CONNECTING';
    watchStatus.className = 'pill mute';
  }

  // Disaster alerts aggregate two upstreams and can take 20 s cold. Start now,
  // paint the three fast feeds immediately, then fold alerts in when they land.
  const alertsPromise = alerts();
  const [w, r, q] = await Promise.allSettled([weather(CENTRE), river(RIVER_POINT), quakes()]);

  const bits = [];

  if (w.status === 'fulfilled') {
    $('#weatherTemp').textContent = `${Math.round(w.value.temp)}°C ${w.value.phrase}`;
    bits.push(`${w.value.phrase.toLowerCase()} ${Math.round(w.value.temp)}°C, wind ${Math.round(w.value.wind)} km/h (Open-Meteo)`);
  } else {
    $('#weatherTemp').textContent = 'unavailable';
    bits.push('weather feed unavailable');
  }

  if (r.status === 'fulfilled') {
    const band = riverBand(r.value.now);
    $('#riverNow').textContent = `${Math.round(r.value.now ?? 0).toLocaleString('en-IN')} m³/s`;
    bits.push(`Krishna discharge ${Math.round(r.value.now ?? 0)} m³/s · ${band.label.toLowerCase()} (Open-Meteo Flood)`);
    if (band.tone === 'bad') $('#riverNow').style.color = 'var(--clay)';
  } else {
    $('#riverNow').textContent = 'unavailable';
    bits.push('river feed unavailable');
  }

  if (q.status === 'fulfilled') {
    const near = q.value.list.filter((x) => {
      const dx = (x.ll[0] - CENTRE[0]) ** 2 + (x.ll[1] - CENTRE[1]) ** 2;
      return Math.sqrt(dx) < 5.4;
    });
    map?.drawQuakes(q.value.list.filter((x) => x.mag >= 2.5));
    const biggest = near.reduce((m, x) => (x.mag > (m?.mag ?? 0) ? x : m), null);
    if (biggest) bits.push(`USGS M${biggest.mag.toFixed(1)} within ~600 km in the past 24 h`);
    else bits.push('no M2.5+ earthquakes within ~600 km in 24 h');
  } else {
    bits.push('USGS feed unavailable');
  }

  // First paint: three feeds in, alerts still outstanding.
  const paint = () => {
    watchText.textContent = bits.join(' · ');
    const fast = [w, r, q].filter((x) => x.status === 'fulfilled').length;
    const done = fast + (alertsReady && a.status === 'fulfilled' ? 1 : 0);
    watchStatus.textContent = !alertsReady ? `${fast}/4 LIVE` : done === 4 ? 'ALL LIVE' : done ? `${done}/4 LIVE` : 'OFFLINE';
    watchStatus.className = 'pill ' + (!alertsReady ? 'warn' : done === 4 ? 'ok' : done ? 'warn' : 'bad');
    $('#watchSrc').textContent = alertsReady
      ? 'ALERTS · USGS · OPEN-METEO'
      : `USGS · OPEN-METEO · ALERTS ${slow ? 'delayed' : 'loading…'}`;
    setFeedState(done, 4);
    watchStatus.title = !alertsReady
      ? 'Disaster alerts are still outstanding; the rest of this strip is live'
      : '';
  };
  let alertsReady = false;
  let slow = false;
  let a = { status: 'rejected' };
  paint();
  const slowTimer = setTimeout(() => { slow = true; paint(); }, 6000);

  [a] = await Promise.allSettled([alertsPromise]);
  clearTimeout(slowTimer);
  alertsReady = true;
  if (a.status === 'fulfilled') {
    const near = a.value.list.filter((x) => x.ll[0] !== undefined);
    map?.drawAlerts(near);
    const regional = near.filter((x) => x.country === 'India' || (x.ll[0] > 8 && x.ll[0] < 24 && x.ll[1] > 76 && x.ll[1] < 92));
    if (regional.length) {
      const top = regional[0];
      bits.unshift(`${a.value.provider}: ${top.alert} alert, ${top.typeLabel.toLowerCase()} ${top.name}${top.country ? ` (${top.country})` : ''}`);
      if (!quiet) log('Hazard watch', `noted live ${a.value.provider} ${top.alert} alert: ${top.typeLabel.toLowerCase()} ${top.name}`, 'warn');
    } else {
      bits.push('no Orange/Red alerts in the India window');
    }
    $('#mapCredit').textContent = `OSM · ${near.length} alerts plotted · ${a.value.provider}`;
  } else {
    bits.push('disaster alert feed unavailable');
  }

  paint();
}

async function loadRoute() {
  const from = HUBS[0].ll;
  const to = state().requests[0]?.ll || CENTRE;
  try {
    const rr = await route(from, to);
    map?.drawRoute(rr.geometry, { from, to, fit: false, color: '#c85c50' });
    $('#eta').textContent = `${Math.round(rr.min)} min`;
    $('#routeNote').textContent = `${rr.km.toFixed(1)} km via OSRM · closure-unaware`;
    $('#routeSource').textContent = rr.source === 'proxy' ? 'OSRM via proxy' : 'OSRM direct';
    $('#routeDot').classList.add('on');
  } catch {
    $('#eta').textContent = 'unavailable';
    $('#routeNote').textContent = 'OSRM unavailable — no estimate is shown rather than a guess';
    $('#routeDot').classList.remove('on');
  }
}

/* ----------------------------------------------------------------- boot */

renderStats();
renderAgents();
renderSupplies();
renderRequests();

map?.drawHubs([HUBS[0].id]);
map?.drawZone(CENTRE);
map?.drawRequests(state().requests);
map?.drawTrucks(fleet(HUBS));

$$('.map-layers button').forEach((b) => {
  b.addEventListener('click', () => {
    $$('.map-layers button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    map?.setStyle(b.dataset.style);
    $('#mapProv').textContent = b.dataset.style === 'street' ? 'Live tiles' : 'Terrain tiles';
  });
});

$('#refreshFeeds')?.addEventListener('click', async (e) => {
  const b = e.currentTarget;
  b.disabled = true;
  b.textContent = 'Refreshing…';
  await loadLive();
  await loadRoute();
  b.disabled = false;
  b.textContent = 'Refresh feeds ↻';
  toast('Live feeds re-queried');
});

window.addEventListener('relay:state', () => {
  renderStats();
  renderSupplies();
  renderRequests();
  map?.drawRequests(state().requests);
});

loadLive();
loadRoute();
