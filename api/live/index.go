package handler

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// maxBody caps how much of an upstream response is relayed to the browser.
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

	target, ttl, err := buildTarget(feed, lat, lon, q)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), timeoutFor(feed))
	defer cancel()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		writeErr(w, http.StatusBadGateway, "could not create upstream request")
		return
	}
		req.Header.Set("User-Agent", "Relay-Response-Hackathon/2.0 (public-data-prototype)")
	req.Header.Set("Accept", "application/json")

	resp, err := (&http.Client{Timeout: timeoutFor(feed)}).Do(req)
	if err != nil {
		writeErr(w, http.StatusBadGateway, "upstream feed unavailable")
		return
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		writeErr(w, http.StatusBadGateway, fmt.Sprintf("upstream returned %d", resp.StatusCode))
		return
	}

	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	if ttl > 0 {
		// stale-if-error keeps the last good copy in front of a flaky upstream
		// instead of showing the operator an empty panel.
		w.Header().Set("Cache-Control", fmt.Sprintf(
			"public, s-maxage=%d, stale-while-revalidate=%d, stale-if-error=%d", ttl, ttl*2, ttl*4))
	} else {
		w.Header().Set("Cache-Control", "no-store")
	}

	buf := make([]byte, 0, 32<<10)
	tmp := make([]byte, 32<<10)
	for {
		n, rerr := resp.Body.Read(tmp)
		if n > 0 {
			if len(buf)+n > maxBody {
				writeErr(w, http.StatusBadGateway, "upstream response too large")
				return
			}
			buf = append(buf, tmp[:n]...)
		}
		if rerr != nil {
			break
		}
	}
	_, _ = w.Write(buf)
}

// timeoutFor gives the slowest upstream the room it needs. GDACS is a large
// inter-agency aggregation and regularly takes 7-15 seconds; every other feed
// answers well inside the default budget.
func timeoutFor(feed string) time.Duration {
	if feed == "gdacs" {
		return 20 * time.Second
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

	case "gdacs":
		now := time.Now().UTC()
		return fmt.Sprintf(
			"https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH?fromDate=%s&toDate=%s&alertlevel=Orange;Red&eventlist=FL,TC,EQ,WF&limit=40",
			now.AddDate(0, 0, -45).Format("2006-01-02"), now.Format("2006-01-02")), 900, nil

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
		return "", 0, fmt.Errorf("unknown feed; use weather, flood, air, quakes, gdacs, route, or detour")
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
