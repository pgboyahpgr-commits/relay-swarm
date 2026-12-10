package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// maxBody caps how much of an upstream response is read.
const maxBody = 2 << 20

// defaultArea is the Krishna basin response area used when no coordinates are supplied.
const (
	defaultLat = 16.5062
	defaultLon = 80.6480
)

// Handler relays a strict allow-list of public, no-key data feeds.
//
// The upstream host is chosen here, never by the caller: the client may pick a
// feed name and coordinates only. Every upstream call has a deadline and a
// bounded response body, and the relayed bytes are capped.
func Handler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", http.MethodGet)
		writeErr(w, http.StatusMethodNotAllowed, "GET required")
		return
	}

	q := r.URL.Query()
	feed := strings.ToLower(strings.TrimSpace(q.Get("feed")))

	lat, lon, err := coords(q)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}

	// Disaster alerts are aggregated from two upstreams and normalised into one
	// shape, so they take their own path.
	if feed == "alerts" || feed == "gdacs" {
		serveAlerts(w, r)
		return
	}

	target, ttl, err := buildTarget(feed, lat, lon, q)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), timeoutFor(feed))
	defer cancel()

	body, err := fetch(ctx, target, timeoutFor(feed))
	if err != nil {
		writeErr(w, http.StatusBadGateway, err.Error())
		return
	}

	writeJSON(w, body, ttl)
}

// fetch performs a bounded upstream GET and returns the body.
func fetch(ctx context.Context, target string, timeout time.Duration) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		return nil, fmt.Errorf("could not create upstream request")
	}
	req.Header.Set("User-Agent", "Relay-Response-Hackathon/2.0 (public-data-prototype)")
	req.Header.Set("Accept", "application/json")

	resp, err := (&http.Client{Timeout: timeout}).Do(req)
	if err != nil {
		return nil, fmt.Errorf("upstream feed unavailable")
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 || resp.StatusCode == http.StatusNoContent {
		return nil, fmt.Errorf("upstream returned %d", resp.StatusCode)
	}

	buf, err := io.ReadAll(io.LimitReader(resp.Body, maxBody+1))
	if err != nil {
		return nil, fmt.Errorf("upstream read failed")
	}
	if len(buf) > maxBody {
		return nil, fmt.Errorf("upstream response too large")
	}
	if len(buf) == 0 {
		return nil, fmt.Errorf("upstream returned no data")
	}
	return buf, nil
}

// writeJSON relays bytes with provenance-preserving cache headers.
func writeJSON(w http.ResponseWriter, body []byte, ttl int) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	if ttl > 0 {
		// stale-if-error keeps the last good copy in front of a flaky upstream
		// instead of showing the operator an empty panel.
		w.Header().Set("Cache-Control", fmt.Sprintf(
			"public, s-maxage=%d, stale-while-revalidate=%d, stale-if-error=%d", ttl, ttl*2, ttl*4))
	} else {
		w.Header().Set("Cache-Control", "no-store")
	}
	_, _ = w.Write(body)
}

/* ------------------------------------------------------- disaster alerts */

// alert is the normalised shape the console renders, whichever upstream answered.
type alert struct {
	ID      string  `json:"id"`
	Name    string  `json:"name"`
	Type    string  `json:"type"`
	Alert   string  `json:"alert"`
	Country string  `json:"country"`
	From    string  `json:"from"`
	To      string  `json:"to"`
	Lat     float64 `json:"lat"`
	Lon     float64 `json:"lon"`
	URL     string  `json:"url"`
}

type alertEnvelope struct {
	Source string  `json:"source"`
	Note   string  `json:"note"`
	Alerts []alert `json:"alerts"`
}

// serveAlerts tries GDACS first (it carries official alert levels), then NASA
// EONET (open natural events). GDACS regularly takes 20+ seconds or times out,
// so it gets a 12-second budget before the fallback is tried; a response that
// names its own source is better than an empty panel.
func serveAlerts(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 24*time.Second)
	defer cancel()

	if list, err := gdacsAlerts(ctx); err == nil && len(list) > 0 {
		writeAlerts(w, alertEnvelope{
			Source: "GDACS",
			Note:   "Orange and Red alerts from the GDACS aggregation, past 45 days.",
			Alerts: list,
		})
		return
	}

	if list, err := eonetAlerts(ctx); err == nil && len(list) > 0 {
		writeAlerts(w, alertEnvelope{
			Source: "NASA EONET",
			Note:   "Open natural events from the NASA Earth Observatory. EONET does not assign an alert level, so events are reported as open, not graded.",
			Alerts: list,
		})
		return
	}

	writeErr(w, http.StatusBadGateway, "upstream feeds unavailable")
}

func writeAlerts(w http.ResponseWriter, e alertEnvelope) {
	body, err := json.Marshal(e)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "could not encode alerts")
		return
	}
	// Shorter cache than the raw feeds: this is a computed view of two upstreams.
	writeJSON(w, body, 600)
}

type gdacsFeature struct {
	Geometry struct {
		Coordinates []float64 `json:"coordinates"`
	} `json:"geometry"`
	Properties struct {
		EventType  string   `json:"eventtype"`
		EventID    int      `json:"eventid"`
		EventName  string   `json:"eventname"`
		AlertLevel string   `json:"alertlevel"`
		Country    string   `json:"country"`
		FromDate   string   `json:"fromdate"`
		ToDate     string   `json:"todate"`
		Latitude   *float64 `json:"latitude"`
		Longitude  *float64 `json:"longitude"`
		URL        struct {
			Report string `json:"report"`
		} `json:"url"`
	} `json:"properties"`
}

var gdacsTypeLabel = map[string]string{
	"EQ": "Earthquake", "TC": "Tropical cyclone", "FL": "Flood", "WF": "Wildfire",
	"VO": "Volcano", "DR": "Drought", "TS": "Tsunami",
}

func gdacsAlerts(ctx context.Context) ([]alert, error) {
	now := time.Now().UTC()
	target := fmt.Sprintf(
		"https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH?fromDate=%s&toDate=%s&alertlevel=Orange;Red&eventlist=FL,TC,EQ,WF&limit=40",
		now.AddDate(0, 0, -45).Format("2006-01-02"), now.Format("2006-01-02"))

	body, err := fetch(ctx, target, 12*time.Second)
	if err != nil {
		return nil, err
	}

	var fc struct {
		Features []gdacsFeature `json:"features"`
	}
	if err := json.Unmarshal(body, &fc); err != nil {
		return nil, fmt.Errorf("gdacs: unexpected payload")
	}

	out := make([]alert, 0, len(fc.Features))
	for _, f := range fc.Features {
		p := f.Properties
		if strings.TrimSpace(p.EventName) == "" {
			continue
		}
		lat, lon := 0.0, 0.0
		if p.Latitude != nil {
			lat = *p.Latitude
		}
		if p.Longitude != nil {
			lon = *p.Longitude
		}
		if lat == 0 && lon == 0 && len(f.Geometry.Coordinates) == 2 {
			lon, lat = f.Geometry.Coordinates[0], f.Geometry.Coordinates[1]
		}
		label := gdacsTypeLabel[p.EventType]
		if label == "" {
			label = p.EventType
		}
		out = append(out, alert{
			ID:      fmt.Sprintf("%s%d", p.EventType, p.EventID),
			Name:    p.EventName,
			Type:    label,
			Alert:   p.AlertLevel,
			Country: p.Country,
			From:    p.FromDate,
			To:      p.ToDate,
			Lat:     lat,
			Lon:     lon,
			URL:     p.URL.Report,
		})
	}
	return out, nil
}

type eonetEvent struct {
	ID         string `json:"id"`
	Title      string `json:"title"`
	Categories []struct {
		ID    string `json:"id"`
		Title string `json:"title"`
	} `json:"categories"`
	Sources []struct {
		ID  string `json:"id"`
		URL string `json:"url"`
	} `json:"sources"`
	Geometry []struct {
		Date        string          `json:"date"`
		Type        string          `json:"type"`
		Coordinates json.RawMessage `json:"coordinates"`
	} `json:"geometry"`
}

func eonetAlerts(ctx context.Context) ([]alert, error) {
	target := "https://eonet.gsfc.nasa.gov/api/v3/events?status=open&days=20"
	body, err := fetch(ctx, target, 12*time.Second)
	if err != nil {
		return nil, err
	}

	var resp struct {
		Events []eonetEvent `json:"events"`
	}
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, fmt.Errorf("eonet: unexpected payload")
	}

	out := make([]alert, 0, len(resp.Events))
	for _, e := range resp.Events {
		if len(e.Geometry) == 0 || strings.TrimSpace(e.Title) == "" {
			continue
		}
		// Use the most recent geometry entry that yields a point.
		var lat, lon float64
		var when string
		ok := false
		for i := len(e.Geometry) - 1; i >= 0; i-- {
			if la, lo, found := firstPoint(e.Geometry[i].Coordinates); found {
				lat, lon, when, ok = la, lo, e.Geometry[i].Date, true
				break
			}
		}
		if !ok {
			continue
		}

		label := "Natural event"
		if len(e.Categories) > 0 && e.Categories[0].Title != "" {
			label = e.Categories[0].Title
		}
		link := ""
		if len(e.Sources) > 0 {
			link = e.Sources[0].URL
		}
		out = append(out, alert{
			ID:    e.ID,
			Name:  e.Title,
			Type:  label,
			Alert: "Open",
			From:  when,
			Lat:   lat,
			Lon:   lon,
			URL:   link,
		})
	}
	return out, nil
}

// firstPoint reads the first coordinate of either a GeoJSON Point ([lon,lat])
// or a Polygon/MultiPolygon ring, and returns it as lat,lon.
func firstPoint(raw json.RawMessage) (float64, float64, bool) {
	var point []float64
	if err := json.Unmarshal(raw, &point); err == nil && len(point) >= 2 {
		return point[1], point[0], true
	}
	var polygon [][][]float64
	if err := json.Unmarshal(raw, &polygon); err == nil && len(polygon) > 0 && len(polygon[0]) > 0 && len(polygon[0][0]) >= 2 {
		return polygon[0][0][1], polygon[0][0][0], true
	}
	return 0, 0, false
}

/* -------------------------------------------------------------- targeting */

// timeoutFor gives the slowest upstream the room it needs.
func timeoutFor(feed string) time.Duration {
	if feed == "alerts" {
		return 24 * time.Second
	}
	return 7 * time.Second
}

// coords reads optional lat/lon query parameters, bounded to a real position on
// Earth, defaulting to the response area.
func coords(q url.Values) (float64, float64, error) {
	lat, lon := defaultLat, defaultLon
	if v := strings.TrimSpace(q.Get("lat")); v != "" {
		f, err := strconv.ParseFloat(v, 64)
		if err != nil || f < -90 || f > 90 {
			return 0, 0, fmt.Errorf("lat must be a number between -90 and 90")
		}
		lat = f
	}
	if v := strings.TrimSpace(q.Get("lon")); v != "" {
		f, err := strconv.ParseFloat(v, 64)
		if err != nil || f < -180 || f > 180 {
			return 0, 0, fmt.Errorf("lon must be a number between -180 and 180")
		}
		lon = f
	}
	return lat, lon, nil
}

// point parses a "lat,lon" pair used by the routing feeds.
func point(raw string) (float64, float64, error) {
	parts := strings.Split(strings.TrimSpace(raw), ",")
	if len(parts) != 2 {
		return 0, 0, fmt.Errorf("coordinates must be written as lat,lon")
	}
	lat, err1 := strconv.ParseFloat(strings.TrimSpace(parts[0]), 64)
	lon, err2 := strconv.ParseFloat(strings.TrimSpace(parts[1]), 64)
	if err1 != nil || err2 != nil || lat < -90 || lat > 90 || lon < -180 || lon > 180 {
		return 0, 0, fmt.Errorf("coordinates must be valid latitudes and longitudes")
	}
	return lat, lon, nil
}

// buildTarget maps a feed name to a fixed upstream URL and a cache TTL.
func buildTarget(feed string, lat, lon float64, q url.Values) (string, int, error) {
	switch feed {
	case "weather":
		return fmt.Sprintf(
			"https://api.open-meteo.com/v1/forecast?latitude=%.4f&longitude=%.4f&current=temperature_2m,relative_humidity_2m,precipitation,rain,showers,weather_code,wind_speed_10m,wind_gusts_10m&timezone=Asia%%2FKolkata",
			lat, lon), 60, nil

	case "flood":
		return fmt.Sprintf(
			"https://flood-api.open-meteo.com/v1/flood?latitude=%.4f&longitude=%.4f&daily=river_discharge,river_discharge_mean,river_discharge_max&forecast_days=5&timezone=Asia%%2FKolkata",
			lat, lon), 300, nil

	case "air":
		return fmt.Sprintf(
			"https://air-quality-api.open-meteo.com/v1/air-quality?latitude=%.4f&longitude=%.4f&current=pm2_5,pm10,european_aqi,us_aqi&timezone=Asia%%2FKolkata",
			lat, lon), 180, nil

	case "earthquakes", "quakes":
		return "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_day.geojson", 120, nil

	case "route":
		from, to, err := routePoints(q)
		if err != nil {
			return "", 0, err
		}
		return fmt.Sprintf(
			"https://router.project-osrm.org/route/v1/driving/%.5f,%.5f;%.5f,%.5f?overview=full&geometries=geojson&alternatives=false&steps=false",
			from[1], from[0], to[1], to[0]), 0, nil

	case "detour":
		// Fixed scenario waypoint: a demonstrable alternate geometry, not a
		// verified road-closure bypass.
		from, to, err := routePoints(q)
		if err != nil {
			return "", 0, err
		}
		midLat := (from[0] + to[0]) / 2
		midLon := (from[1]+to[1])/2 + 0.09
		return fmt.Sprintf(
			"https://router.project-osrm.org/route/v1/driving/%.5f,%.5f;%.5f,%.5f;%.5f,%.5f?overview=full&geometries=geojson&steps=false",
			from[1], from[0], midLon, midLat, to[1], to[0]), 0, nil

	default:
		return "", 0, fmt.Errorf("unknown feed; use weather, flood, air, quakes, alerts, route, or detour")
	}
}

func routePoints(q url.Values) ([2]float64, [2]float64, error) {
	var from, to [2]float64
	fromRaw, toRaw := q.Get("from"), q.Get("to")

	if strings.TrimSpace(fromRaw) == "" || strings.TrimSpace(toRaw) == "" {
		// Default exercise leg: Guntur depot to Vijayawada General.
		return [2]float64{16.3067, 80.4365}, [2]float64{16.5062, 80.6480}, nil
	}

	fromLat, fromLon, err := point(fromRaw)
	if err != nil {
		return from, to, fmt.Errorf("from: %w", err)
	}
	toLat, toLon, err := point(toRaw)
	if err != nil {
		return from, to, fmt.Errorf("to: %w", err)
	}
	return [2]float64{fromLat, fromLon}, [2]float64{toLat, toLon}, nil
}

func writeErr(w http.ResponseWriter, code int, msg string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	_, _ = fmt.Fprintf(w, `{"error":%q}`, msg)
}
