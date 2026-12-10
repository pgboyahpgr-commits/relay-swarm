/* map.js — Leaflet situational map shared by overview, map and request pages.
   Tiles and route geometry are real; scenario markers are generated. */

import { CENTRE, HUBS, PRIORITY_META, noteFeed } from './data.js';
import { esc } from './core.js';

const TILES = {
  street: {
    url: 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
    attr: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    // Retina screens get native-resolution tiles by requesting one zoom level
    // deeper than the view. OSM serves to z19, so the view caps at 18.
    max: 18,
  },
  terrain: {
    url: 'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',
    attr: '© <a href="https://opentopomap.org">OpenTopoMap</a> · © OpenStreetMap contributors',
    // OpenTopoMap serves to z17, so the view caps at 16 under retina.
    max: 16,
  },
};

const pin = (html, cls = '') => window.L.divIcon({ className: cls, html, iconSize: [30, 30], iconAnchor: [15, 15] });

export function createMap(host, opts = {}) {
  if (!window.L || !host) return null;
  const { zoom = 10, scrollWheelZoom = false, centre = CENTRE } = opts;

  const map = window.L.map(host, {
    zoomControl: false,
    scrollWheelZoom,
    attributionControl: true,
    preferCanvas: true,
  }).setView(centre, zoom);

  window.L.control.zoom({ position: 'bottomright' }).addTo(map);

  const base = window.L.tileLayer(TILES.street.url, {
    maxZoom: TILES.street.max, detectRetina: true, attribution: TILES.street.attr,
  }).addTo(map);
  const terrain = window.L.tileLayer(TILES.terrain.url, {
    maxZoom: TILES.terrain.max, detectRetina: true, attribution: TILES.terrain.attr,
  });

  // The tile endpoint is a live public source like any other: report it.
  let tilesCounted = false;
  base.on('load', () => {
    if (tilesCounted) return;
    tilesCounted = true;
    noteFeed('tiles', true, 'direct');
  });
  base.on('tileerror', () => noteFeed('tiles', false, 'direct'));

  const layers = {
    hubs: window.L.layerGroup().addTo(map),
    requests: window.L.layerGroup().addTo(map),
    trucks: window.L.layerGroup().addTo(map),
    quakes: window.L.layerGroup().addTo(map),
    alerts: window.L.layerGroup().addTo(map),
    route: window.L.layerGroup().addTo(map),
    zone: window.L.layerGroup().addTo(map),
    user: window.L.layerGroup().addTo(map),
  };

  let style = 'street';

  const api = {
    map,
    layers,
    setStyle(next) {
      if (next === style) return;
      if (next === 'street') { map.removeLayer(terrain); base.addTo(map); }
      else { map.removeLayer(base); terrain.addTo(map); }
      style = next;
    },
    get style() { return style; },

    drawHubs(active = []) {
      layers.hubs.clearLayers();
      HUBS.forEach((h) => {
        const isActive = active.includes(h.id);
        window.L.marker(h.ll, {
          icon: pin(`<span class="hub-pin${isActive ? ' active' : ''}">✚</span>`),
          title: h.name,
        }).bindPopup(`<b>${h.name}</b>Scenario staging point · ${h.capacity}<br>${h.note}`).addTo(layers.hubs);
      });
    },

    drawZone(ll = CENTRE, radius = 2600) {
      layers.zone.clearLayers();
      window.L.circle(ll, {
        radius, color: '#d9a54a', weight: 1.4, dashArray: '6 5',
        fillColor: '#d9a54a', fillOpacity: 0.12,
      }).bindPopup('<b>Scenario impact zone</b>Illustrative boundary · not a live flood extent').addTo(layers.zone);
    },

    drawRequests(list) {
      layers.requests.clearLayers();
      list.forEach((r) => {
        const tone = PRIORITY_META[r.priority]?.tone || 'mute';
        const colour = { bad: '#bf5347', warn: '#d9a54a', info: '#3f68ad', mute: '#77857c' }[tone];
        window.L.circleMarker(r.ll, {
          radius: 8, color: '#fff', weight: 2.4, fillColor: colour, fillOpacity: 1,
        }).bindPopup(`<b>${r.site}</b>${r.sector} · ${r.people} people<br>${r.needs.join(', ')} · ${PRIORITY_META[r.priority]?.label || r.priority}<br><em>Scenario request</em>`).addTo(layers.requests);
      });
    },

    drawTrucks(list) {
      layers.trucks.clearLayers();
      // Vehicles are drawn as decoration: 22 overlapping pins cannot all be
      // focusable targets, and screen-reader users get the full, labelled
      // roster in the fleet table instead.
      list.filter((v) => v.status !== 'offline').forEach((v) => {
        window.L.marker(v.ll, {
          icon: pin('<span class="truck-pin">↗</span>'),
          title: `${v.id} · ${v.type}`,
          interactive: false,
          keyboard: false,
          opacity: v.status === 'maintenance' ? 0.45 : 1,
        }).addTo(layers.trucks);
      });
    },

    drawQuakes(list) {
      layers.quakes.clearLayers();
      list.forEach((q) => {
        window.L.circleMarker(q.ll, {
          radius: Math.min(12, 4 + q.mag), color: '#fff', weight: 1.6,
          fillColor: q.mag >= 4 ? '#bf5347' : '#d9a54a', fillOpacity: 0.8,
        }).bindPopup(`<b>USGS M${esc(q.mag.toFixed(1))}</b>${esc(q.place)}<br>Depth ${esc(q.depth)} km · past 24 h`).addTo(layers.quakes);
      });
    },

    drawAlerts(list) {
      layers.alerts.clearLayers();
      list.slice(0, 12).forEach((a) => {
        if (!Number.isFinite(a.ll?.[0])) return;
        window.L.marker(a.ll, {
          icon: pin(`<span class="alert-pin ${a.alert === 'Red' ? 'red' : 'orange'}">!</span>`),
          title: `${a.name} · ${a.typeLabel}`,
        }).bindPopup(`<b>${esc(a.name)}</b>${esc(a.typeLabel)} · ${esc(a.alert)} alert<br>${esc(a.country || '')}<br><em>Live public alert feed</em>`).addTo(layers.alerts);
      });
    },

    drawRoute(geometry, opts2 = {}) {
      layers.route.clearLayers();
      if (!geometry?.length) return;
      const line = window.L.polyline(geometry, {
        color: opts2.color || '#2c7a58', weight: 4.5, opacity: 0.92, lineJoin: 'round',
      }).addTo(layers.route);
      if (opts2.fit !== false) map.fitBounds(line.getBounds(), { padding: [36, 36] });
      if (opts2.from) window.L.circleMarker(opts2.from, { radius: 6, color: '#fff', weight: 2, fillColor: '#2c7a58', fillOpacity: 1 }).addTo(layers.route);
      if (opts2.to) window.L.circleMarker(opts2.to, { radius: 6, color: '#fff', weight: 2, fillColor: '#bf5347', fillOpacity: 1 }).addTo(layers.route);
      return line;
    },

    clearRoute() { layers.route.clearLayers(); },

    fit(list, padding = 40) {
      if (!list?.length) return;
      map.fitBounds(window.L.latLngBounds(list), { padding: [padding, padding] });
    },

    focus(ll, z = 13) { map.setView(ll, z, { animate: true }); },

    showUser(lat, lon) {
      layers.user.clearLayers();
      window.L.circleMarker([lat, lon], { radius: 8, color: '#fff', weight: 3, fillColor: '#3f68ad', fillOpacity: 1 })
        .bindPopup('<b>Your device</b>Held in this page only').addTo(layers.user);
      map.setView([lat, lon], 12);
    },
    clearUser() { layers.user.clearLayers(); },

    invalidate() { setTimeout(() => map.invalidateSize(), 120); },
  };

  setTimeout(() => map.invalidateSize(), 200);
  return api;
}
