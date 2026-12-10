# Relay — Response Operations

A human-led emergency response console for the Krishna basin: live public data, a deterministic allocation engine, and an approval gate a machine cannot open.

**Live:** https://relay-swarm.vercel.app

Built for the challenge *"Autonomous Emergency Response & Supply Chain Logistics"* — and deliberately built to say where every number comes from.

---

## Pages

| Route | What it is |
|---|---|
| `/` | Command centre — incident banner, live hazard watch, key figures, operations map, agent rail, priority queue, audit feed |
| `/map` | Situational map — OSM street/terrain tiles, GDACS alerts, USGS earthquakes, river discharge, air quality, real OSRM route planner |
| `/requests` | Dispatch queue — deterministic allocation, OSRM road route, decision log, commander approval |
| `/fleet` | 22-vehicle scenario fleet — readiness, payload, fuel, assignment |
| `/supplies` | Inventory across three hubs — par levels, burn-rate cover, movements, replenishment notes |
| `/agents` | Scenario runner — five rule-based roles, executed step by step over live feeds |
| `/reports` | Sitrep generator — markdown and JSON export, feed status, full audit trail |
| `/about` | Data & limitations — exactly what is live, what is simulated, how the engine works |

Shared design system and shell: `assets/styles.css`, `assets/core.js`. One ES module per page in `assets/pages/`.

## What is live

All keyless public feeds, relayed through a Go function with a fixed allow-list, a 7-second deadline and a 2 MB response cap. The browser picks a feed name and coordinates — never a host.

- **OpenStreetMap** — street and terrain tiles (OpenTopoMap)
- **OSRM demo server** — real road geometry, distance and travel time
- **Open-Meteo forecast** — temperature, humidity, rain, wind, gusts
- **Open-Meteo Flood API** — modelled river discharge, 5-day window
- **Open-Meteo Air Quality** — PM2.5, PM10, European AQI
- **USGS** — global earthquakes, past 24 hours
- **GDACS** — Orange and Red global disaster alerts, with **NASA EONET** open natural events as a labelled fallback

If a feed fails, the interface states the failure. It never fills the gap with a guess.

GDACS is a slow, intermittently broken inter-agency aggregate (observed 1 s cached, 37 s cold, and outright timeouts). So the alert feed is defended in three layers: the console paints the three fast feeds first and marks alerts "loading…" then "delayed"; the proxy tries GDACS for 20 seconds and then falls back to NASA EONET; and the normalised response names the upstream that answered (`source: "GDACS"` or `"NASA EONET"`). EONET has no alert levels, so its events are reported as `Open` rather than given a severity they do not have.

## What is simulated

The incident (flood escalation, bridge outage), request sites, headcounts, inventory, the 22-vehicle fleet, drivers, fuel, delivery status, and the stock figures fed to the allocation engine. Fleet and request data come from a fixed seed, so the exercise reproduces exactly.

Coordination is five deterministic rules in plain JavaScript. There is no language model and no agent framework.

## The allocation rule, exactly

`POST /api/dispatch` — no I/O, pure function of the request body:

1. Apply a priority ceiling: critical 100%, high 90%, medium 70%, low 50%.
2. Evaluate needs in protection order: medical kits → water → food → shelter → power.
3. Never draw a stock line below 15% of its par level — that reserve is untouchable.
4. Allocate the lesser of the ceiling target and usable stock; state every shortfall.
5. Set `requires_human_approval: true`. The endpoint never dispatches.

Every step is written into `decision_log`, so the plan can be audited or overridden.

If the function is unreachable, the client shows a local copy of the same rules and labels it — it does not fabricate an engine result.

## API

| Endpoint | Notes |
|---|---|
| `GET /api/live?feed=weather\|flood\|air\|quakes\|alerts\|route\|detour` | `lat`, `lon` optional; `from`, `to` as `lat,lon` for routing. `alerts` normalises GDACS and NASA EONET and reports which one answered |
| `POST /api/dispatch` | Deterministic allocation; rejects unknown JSON fields |

## Run locally

```sh
python3 -m http.server 8000
```

Open `http://localhost:8000`. Without the Go functions the browser falls back to calling the public APIs directly, and the planning endpoint falls back to the labelled local rule copy. For the full stack, use `npx vercel dev`.

## Checks

```sh
gofmt -l -w api/dispatch.go api/dispatch_test.go api/live/index.go api/live/index_test.go
go vet ./...
go test ./...
```

Both packages pass. Tests cover allocation ceilings, the reserve floor, duplicate needs, unknown items, validation, JSON strictness, determinism, the feed allow-list, coordinate bounds and method handling.

## Honest limits

- OSRM is not closure-aware and is not a safety router.
- Open-Meteo river discharge is a model, not an official flood warning.
- GDACS, NASA EONET and USGS are global feeds: no alert is not local safety.
- No SMS, AIS, telematics, warehouse, hospital or finance integration is connected.
- State lives in this browser's `localStorage` only.
- A human commander authorises every dispatch. That is the design, not a gap.
