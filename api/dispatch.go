package handler

import (
	"encoding/json"
	"net/http"
	"strings"
)

type request struct {
	Scenario    string `json:"scenario"`
	Origin      string `json:"origin"`
	Destination string `json:"destination"`
	Priority    string `json:"priority"`
}
type route struct {
	Name   string `json:"name"`
	KM     int    `json:"km"`
	ETA    string `json:"eta"`
	Reason string `json:"reason"`
}
type response struct {
	Mode   string   `json:"mode"`
	Route  route    `json:"route"`
	Agents []string `json:"agents"`
	Notice string   `json:"notice"`
}

// Handler is a deterministic, explainable route-planning endpoint for the prototype.
// Integrate verified map/weather feeds before using route estimates operationally.
func Handler(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		http.Error(w, `{"error":"POST required"}`, http.StatusMethodNotAllowed)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
	var in request
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		http.Error(w, `{"error":"invalid JSON"}`, http.StatusBadRequest)
		return
	}
	if strings.TrimSpace(in.Destination) == "" {
		http.Error(w, `{"error":"destination is required"}`, http.StatusBadRequest)
		return
	}
	plan := response{Mode: "simulation", Agents: []string{"weather", "inventory", "routing", "equity"}, Notice: "Planning estimate only; validate field conditions and approve with a human commander."}
	if strings.Contains(strings.ToLower(in.Scenario), "bridge") {
		plan.Route = route{Name: "Southern alternate", KM: 34, ETA: "53 min", Reason: "Primary corridor marked unavailable in the scenario. The southern approach adds 6 km and avoids the closure; confirm road access before dispatch."}
	} else {
		plan.Route = route{Name: "River corridor B", KM: 28, ETA: "42 min", Reason: "Selected to avoid the simulated flood-risk boundary while prioritising the critical medical request. Validate current road and water conditions."}
	}
	w.WriteHeader(http.StatusOK)
	_ = json.NewEncoder(w).Encode(plan)
}
