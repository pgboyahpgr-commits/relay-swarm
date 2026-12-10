package handler

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"time"
)

// Live serves a small allow-list of public, no-key data feeds. Provider URLs are fixed
// server-side (never accepted from the request), with a deadline and bounded response.
func Handler(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "public, s-maxage=60, stale-while-revalidate=120")
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", http.MethodGet)
		http.Error(w, `{"error":"GET required"}`, http.StatusMethodNotAllowed)
		return
	}
	var target string
	switch r.URL.Query().Get("feed") {
	case "weather":
		target = "https://api.open-meteo.com/v1/forecast?latitude=16.5062&longitude=80.6480&current=temperature_2m,relative_humidity_2m,precipitation,rain,showers,weather_code,wind_speed_10m&timezone=Asia%2FKolkata"
	case "earthquakes":
		target = "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_hour.geojson"
	case "route":
		target = "https://router.project-osrm.org/route/v1/driving/80.411,16.30;80.648,16.506?overview=full&geometries=geojson&alternatives=true&steps=false"
	case "detour":
		// Fixed scenario waypoint for a demonstrable alternate geometry; this is not a verified road closure bypass.
		target = "https://router.project-osrm.org/route/v1/driving/80.411,16.30;80.52,16.39;80.648,16.506?overview=full&geometries=geojson&steps=false"
	default:
		http.Error(w, `{"error":"unknown feed; use weather, earthquakes, route, or detour"}`, http.StatusBadRequest)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 7*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		http.Error(w, `{"error":"could not create upstream request"}`, http.StatusBadGateway)
		return
	}
	req.Header.Set("User-Agent", "Relay-Response-Hackathon/1.0 (public-data-prototype)")
	resp, err := (&http.Client{Timeout: 7 * time.Second}).Do(req)
	if err != nil {
		http.Error(w, `{"error":"upstream feed unavailable"}`, http.StatusBadGateway)
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		http.Error(w, fmt.Sprintf(`{"error":"upstream returned %d"}`, resp.StatusCode), http.StatusBadGateway)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	if _, err := io.Copy(w, io.LimitReader(resp.Body, 2<<20)); err != nil {
		return
	}
}
