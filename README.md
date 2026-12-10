# Relay — Response Operations

Hackathon MVP for emergency-response logistics coordination. Static dashboard + Go serverless public-data proxy, configured for Vercel.

**Live demo:** https://relay-swarm.vercel.app

## Run locally

```sh
python3 -m http.server 8000
```

Open `http://localhost:8000`. The browser requests `/api/live` first; if running via a plain static server and that route is unavailable, it falls back to the public APIs directly. Offline, the illustrative map stays visible and the interface reports feed failures.

## End-to-end demo flow

1. Live hazard watch checks the **USGS past-hour earthquake feed** around the Krishna response area. Events are signals—not damage assessments. Use **Refresh feeds** to retry.
2. Show **Open-Meteo** current conditions, **OpenStreetMap** map tiles and a real **OSRM** road-network estimate.
3. Click **＋ Run scenario**. The flood exercise progresses through four deterministic roles: weather context → inventory check → road route → critical-need ordering.
4. The plan caps proposed quantities against the on-screen scenario stock. The commander must review and explicitly approve; approval only deducts local demo stock and logs a simulated order.
5. Click **Bridge outage**. The app queries OSRM alternatives and, if none are returned, requests a real road route via a fixed demo waypoint. That route is only a route-geometry demonstration: the injected outage is not live and the detour is not verified to bypass a real closure. If no route data is available, the app withholds a plan.
6. Export a situation report and open **Data & limitations**.

## Public feeds and Go functions

- **OpenStreetMap** standard tiles via Leaflet.
- **OSRM public demo** route and fixed-waypoint detour probe; public service, rate-limited, no closure awareness.
- **Open-Meteo** current conditions at the response area, no API key.
- **USGS** past-hour earthquake GeoJSON; map/watch show nearby events, not damage.
- `api/live/index.go` proxies a strict allow-list (`weather`, `earthquakes`, `route`, `detour`) with timeouts and response limits. It accepts no arbitrary URL.
- `api/dispatch.go` is a deterministic Go planning endpoint.

## Browser permissions

The **Permissions** centre requests nothing on load. On explicit click, users may enable non-persistent desktop notifications or use one-time geolocation to center the map. Device coordinates stay in page memory and are not sent to Relay's API or saved. The browser's map-tile requests may reveal the viewed area to OpenStreetMap tile servers. Denied permissions cannot be overridden by the website; the UI guides users to browser site settings. Background Web Push is not configured.

## Checks

```sh
gofmt -w api/dispatch.go api/dispatch_test.go api/live/index.go
go test ./...
node --check app.js
```

## What is live vs simulated

**Live, best-effort:** base map tiles, public weather observation, generic OSRM route geometry/time, and global USGS seismic feed filtered to the response radius.

**Simulated:** flood/bridge incident, fleet GPS and availability, inventory, requests/people counts, agent roles/reasoning, and dispatch. Agent roles currently run transparent deterministic rules in the browser—not an LLM or Eino swarm. No SMS, AIS, live vehicle feed, operational flood warning, field inventory integration, or physical dispatch is connected. OSRM is not a safety router. Require field verification and human command approval.
