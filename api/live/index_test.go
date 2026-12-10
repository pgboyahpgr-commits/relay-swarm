package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

func q(values map[string]string) url.Values {
	v := url.Values{}
	for k, val := range values {
		v.Set(k, val)
	}
	return v
}

func TestBuildTargetUsesAllowListedHosts(t *testing.T) {
	cases := map[string]string{
		"weather": "https://api.open-meteo.com/v1/forecast",
		"flood":   "https://flood-api.open-meteo.com/v1/flood",
		"air":     "https://air-quality-api.open-meteo.com/v1/air-quality",
		"quakes":  "https://earthquake.usgs.gov/",
		"route":   "https://router.project-osrm.org/route/v1/driving/",
		"detour":  "https://router.project-osrm.org/route/v1/driving/",
	}
	for feed, prefix := range cases {
		t.Run(feed, func(t *testing.T) {
			target, _, err := buildTarget(feed, defaultLat, defaultLon, q(nil))
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if !strings.HasPrefix(target, prefix) {
				t.Errorf("target = %q, want prefix %q", target, prefix)
			}
		})
	}
}

func TestBuildTargetRejectsUnknownFeed(t *testing.T) {
	if _, _, err := buildTarget("http://evil.example", defaultLat, defaultLon, q(nil)); err == nil {
		t.Fatal("expected an error for an unknown feed")
	}
}

func TestCoordinatesAreApplied(t *testing.T) {
	target, _, err := buildTarget("weather", 12.9716, 77.5946, q(nil))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(target, "latitude=12.9716") || !strings.Contains(target, "longitude=77.5946") {
		t.Errorf("target does not carry coordinates: %s", target)
	}
}

func TestCoordsValidation(t *testing.T) {
	if _, _, err := coords(q(map[string]string{"lat": "91", "lon": "80"})); err == nil {
		t.Error("latitude above 90 should fail")
	}
	if _, _, err := coords(q(map[string]string{"lat": "16", "lon": "-181"})); err == nil {
		t.Error("longitude below -180 should fail")
	}
	if _, _, err := coords(q(map[string]string{"lat": "abc"})); err == nil {
		t.Error("non-numeric latitude should fail")
	}
	lat, lon, err := coords(q(nil))
	if err != nil || lat != defaultLat || lon != defaultLon {
		t.Errorf("defaults = %v,%v,%v", lat, lon, err)
	}
}

func TestPointParsing(t *testing.T) {
	lat, lon, err := point("16.5062,80.648")
	if err != nil || lat != 16.5062 || lon != 80.648 {
		t.Fatalf("got %v %v %v", lat, lon, err)
	}
	for _, bad := range []string{"16.5", "a,b", "91,80"} {
		if _, _, err := point(bad); err == nil {
			t.Errorf("%q should be rejected", bad)
		}
	}
}

func TestRouteDefaultsToExerciseLeg(t *testing.T) {
	from, to, err := routePoints(q(nil))
	if err != nil {
		t.Fatal(err)
	}
	if from != [2]float64{16.3067, 80.4365} || to != [2]float64{16.5062, 80.6480} {
		t.Errorf("default leg = %v -> %v", from, to)
	}
}

func TestHandlerRejectsPost(t *testing.T) {
	req := httptest.NewRequest(http.MethodPost, "/api/live?feed=weather", nil)
	rec := httptest.NewRecorder()
	Handler(rec, req)
	if rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("status = %d, want 405", rec.Code)
	}
}

func TestHandlerRejectsUnknownFeed(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/api/live?feed=secrets", nil)
	rec := httptest.NewRecorder()
	Handler(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), "unknown feed") {
		t.Errorf("body = %s", rec.Body.String())
	}
}

func TestHandlerRejectsMalformedCoordinates(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/api/live?feed=weather&lat=999", nil)
	rec := httptest.NewRecorder()
	Handler(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", rec.Code)
	}
}

func TestFirstPointHandlesPointAndPolygon(t *testing.T) {
	lat, lon, ok := firstPoint(json.RawMessage(`[80.2,15.8]`))
	if !ok || lat != 15.8 || lon != 80.2 {
		t.Fatalf("point = %v %v %v", lat, lon, ok)
	}
	lat, lon, ok = firstPoint(json.RawMessage(`[[[80.1,15.1],[80.2,15.2]]]`))
	if !ok || lat != 15.1 || lon != 80.1 {
		t.Fatalf("polygon = %v %v %v", lat, lon, ok)
	}
	if _, _, ok := firstPoint(json.RawMessage(`"nope"`)); ok {
		t.Error("a non-coordinate payload should not parse")
	}
}

func TestAlertEnvelopeRoundTrips(t *testing.T) {
	e := alertEnvelope{
		Source: "NASA EONET",
		Note:   "Open natural events.",
		Alerts: []alert{{ID: "EONET_1", Name: "Tropical Cyclone Kaani", Type: "Severe Storms", Alert: "Open", Lat: 15.8, Lon: 80.2}},
	}
	body, err := json.Marshal(e)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(body), `"source":"NASA EONET"`) || !strings.Contains(string(body), `"alert":"Open"`) {
		t.Errorf("unexpected envelope: %s", body)
	}
}
