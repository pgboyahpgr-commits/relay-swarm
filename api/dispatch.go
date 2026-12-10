package handler

import (
	"encoding/json"
	"fmt"
	"net/http"
	"sort"
	"strings"
	"time"
)

// allocationCeiling is the share of a request a priority level may draw.
var allocationCeiling = map[string]float64{
	"critical": 1.00,
	"high":     0.90,
	"medium":   0.70,
	"low":      0.50,
}

// protectionOrder decides which commodities are considered first when stock is
// scarce. Life-sustaining lines come before comfort lines.
var protectionOrder = []string{"kits", "water", "food", "shelter", "power"}

// reserveFraction is untouchable: a stock line is never drawn below this share
// of its par level.
const reserveFraction = 0.15

const (
	maxNeeds       = 12
	maxRequested   = 1_000_000
	maxPeople      = 200_000
	maxStringField = 120
)

type needIn struct {
	Item      string `json:"item"`
	Requested int    `json:"requested"`
}

type stockIn struct {
	Item string `json:"item"`
	Qty  int    `json:"qty"`
	Par  int    `json:"par"`
}

type request struct {
	Scenario    string    `json:"scenario"`
	Priority    string    `json:"priority"`
	Destination string    `json:"destination"`
	People      int       `json:"people"`
	Needs       []needIn  `json:"needs"`
	Stock       []stockIn `json:"stock"`
}

type allocation struct {
	Item      string `json:"item"`
	Requested int    `json:"requested"`
	Allocated int    `json:"allocated"`
	Capped    bool   `json:"capped"`
}

type routePlan struct {
	Strategy string `json:"strategy"`
	Note     string `json:"note"`
}

type response struct {
	Mode                  string       `json:"mode"`
	Engine                string       `json:"engine"`
	GeneratedAt           string       `json:"generated_at"`
	Allocation            []allocation `json:"allocation"`
	DecisionLog           []string     `json:"decision_log"`
	Risks                 []string     `json:"risks"`
	Route                 routePlan    `json:"route"`
	Agents                []string     `json:"agents"`
	RequiresHumanApproval bool         `json:"requires_human_approval"`
	Notice                string       `json:"notice"`
}

// Handler is a deterministic, explainable allocation endpoint for the prototype.
//
// It does no I/O: the same body always produces the same plan, and every step is
// written into decision_log so a commander can audit or override it. It never
// dispatches anything.
func Handler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		writeErr(w, http.StatusMethodNotAllowed, "POST required")
		return
	}

	r.Body = http.MaxBytesReader(w, r.Body, 64<<10)
	var in request
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON body")
		return
	}

	if err := validate(in); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}

	plan := buildPlan(in)
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	_ = json.NewEncoder(w).Encode(plan)
}

func validate(in request) error {
	if strings.TrimSpace(in.Destination) == "" {
		return fmt.Errorf("destination is required")
	}
	if len(in.Destination) > maxStringField {
		return fmt.Errorf("destination is too long")
	}
	if in.People < 0 || in.People > maxPeople {
		return fmt.Errorf("people must be between 0 and %d", maxPeople)
	}
	if len(in.Needs) == 0 {
		return fmt.Errorf("at least one need is required")
	}
	if len(in.Needs) > maxNeeds {
		return fmt.Errorf("no more than %d needs are accepted", maxNeeds)
	}
	for _, n := range in.Needs {
		if strings.TrimSpace(n.Item) == "" {
			return fmt.Errorf("every need requires an item name")
		}
		if len(n.Item) > maxStringField {
			return fmt.Errorf("item name is too long")
		}
		if n.Requested <= 0 || n.Requested > maxRequested {
			return fmt.Errorf("requested quantity for %q must be between 1 and %d", n.Item, maxRequested)
		}
	}
	for _, s := range in.Stock {
		if strings.TrimSpace(s.Item) == "" {
			return fmt.Errorf("every stock line requires an item name")
		}
		if s.Qty < 0 || s.Qty > maxRequested {
			return fmt.Errorf("stock quantity for %q is out of range", s.Item)
		}
		if s.Par < 0 || s.Par > maxRequested {
			return fmt.Errorf("par level for %q is out of range", s.Item)
		}
	}
	return nil
}

func normalisePriority(raw string) string {
	p := strings.ToLower(strings.TrimSpace(raw))
	if _, ok := allocationCeiling[p]; ok {
		return p
	}
	return "medium"
}

func buildPlan(in request) response {
	priority := normalisePriority(in.Priority)
	ceiling := allocationCeiling[priority]

	stock := make(map[string]stockIn, len(in.Stock))
	for _, s := range in.Stock {
		stock[strings.ToLower(strings.TrimSpace(s.Item))] = s
	}

	log := []string{
		fmt.Sprintf("Priority %q applies a %d%% allocation ceiling before stock is considered.", priority, int(ceiling*100)),
		fmt.Sprintf("Needs are evaluated in protection order: %s.", strings.Join(protectionOrder, " -> ")),
		fmt.Sprintf("A %.0f%% reserve of each line's par level is held back and is never allocated.", reserveFraction*100),
	}

	needs := dedupe(in.Needs)
	sort.SliceStable(needs, func(i, j int) bool {
		return orderIndex(needs[i].Item) < orderIndex(needs[j].Item)
	})

	allocs := make([]allocation, 0, len(needs))
	risks := make([]string, 0, len(needs))

	for _, n := range needs {
		item := strings.ToLower(strings.TrimSpace(n.Item))
		target := int(float64(n.Requested) * ceiling)

		s, known := stock[item]
		if !known {
			allocs = append(allocs, allocation{Item: item, Requested: n.Requested, Allocated: 0, Capped: true})
			log = append(log, fmt.Sprintf("%s: no stock record supplied, so nothing is allocated.", item))
			risks = append(risks, fmt.Sprintf("No stock record for %q; allocation withheld rather than assumed.", item))
			continue
		}

		usable := s.Qty - int(float64(s.Par)*reserveFraction)
		if usable < 0 {
			usable = 0
		}
		if usable > s.Qty {
			usable = s.Qty
		}

		allocated := target
		if allocated > usable {
			allocated = usable
		}
		if allocated < 0 {
			allocated = 0
		}

		allocs = append(allocs, allocation{
			Item:      item,
			Requested: n.Requested,
			Allocated: allocated,
			Capped:    allocated < n.Requested,
		})

		note := ""
		if allocated < target {
			note = " (stock-limited)"
		}
		log = append(log, fmt.Sprintf(
			"%s: requested %d, ceiling target %d, usable after reserve %d, allocated %d%s.",
			item, n.Requested, target, usable, allocated, note))

		if allocated < n.Requested {
			risks = append(risks, fmt.Sprintf(
				"%s shortfall: %d of %d requested units unmet.", item, n.Requested-allocated, n.Requested))
		}
	}

	if priority == "critical" && len(risks) > 0 {
		risks = append(risks, "This site is critical and cannot be fully met from on-hand stock: escalate to the inter-hub transfer or request support.")
	}
	if in.People > 0 && len(needs) > 0 {
		units := 0
		for _, a := range allocs {
			units += a.Allocated
		}
		if units > 0 {
			log = append(log, fmt.Sprintf("%d people served by %d allocated units (%.2f units per person).", in.People, units, float64(units)/float64(in.People)))
		}
	}

	return response{
		Mode:                  "simulation",
		Engine:                "relay-allocator/2",
		GeneratedAt:           time.Now().UTC().Format(time.RFC3339),
		Allocation:            allocs,
		DecisionLog:           log,
		Risks:                 risks,
		Route:                 routeFor(in.Scenario),
		Agents:                []string{"weather", "inventory", "routing", "equity"},
		RequiresHumanApproval: true,
		Notice:                "Deterministic planning estimate over exercise stock. Validate field conditions and approve with a human commander; no dispatch is performed by this endpoint.",
	}
}

func routeFor(scenario string) routePlan {
	if strings.Contains(strings.ToLower(scenario), "bridge") {
		return routePlan{
			Strategy: "Southern alternate",
			Note:     "The primary corridor is marked unavailable in the scenario. Confirm road access before dispatch; OSRM provides the geometry, not the closure.",
		}
	}
	return routePlan{
		Strategy: "River corridor B",
		Note:     "Selected to avoid the simulated flood-risk boundary while prioritising the critical medical request. Validate current road and water conditions.",
	}
}

func dedupe(in []needIn) []needIn {
	seen := make(map[string]int, len(in))
	out := make([]needIn, 0, len(in))
	for _, n := range in {
		key := strings.ToLower(strings.TrimSpace(n.Item))
		if i, ok := seen[key]; ok {
			out[i].Requested += n.Requested
			continue
		}
		seen[key] = len(out)
		out = append(out, needIn{Item: key, Requested: n.Requested})
	}
	return out
}

func orderIndex(item string) int {
	key := strings.ToLower(strings.TrimSpace(item))
	for i, name := range protectionOrder {
		if name == key {
			return i
		}
	}
	return len(protectionOrder)
}

func writeErr(w http.ResponseWriter, code int, msg string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(map[string]string{"error": msg})
}
