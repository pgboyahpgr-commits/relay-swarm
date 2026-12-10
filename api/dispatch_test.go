package handler

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func post(t *testing.T, body any) *httptest.ResponseRecorder {
	t.Helper()
	raw, err := json.Marshal(body)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	req := httptest.NewRequest(http.MethodPost, "/api/dispatch", bytes.NewReader(raw))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	Handler(rec, req)
	return rec
}

func decode(t *testing.T, rec *httptest.ResponseRecorder) response {
	t.Helper()
	var out response
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode %q: %v", rec.Body.String(), err)
	}
	return out
}

func baseRequest() request {
	return request{
		Scenario:    "flood",
		Priority:    "critical",
		Destination: "Vijayawada General",
		People:      640,
		Needs:       []needIn{{Item: "water", Requested: 1280}, {Item: "kits", Requested: 26}},
		Stock: []stockIn{
			{Item: "water", Qty: 1240, Par: 1600},
			{Item: "kits", Qty: 386, Par: 420},
		},
	}
}

func TestPlanAllocatesWithinStock(t *testing.T) {
	rec := post(t, baseRequest())
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body)
	}
	plan := decode(t, rec)

	if plan.Mode != "simulation" {
		t.Errorf("mode = %q, want simulation", plan.Mode)
	}
	if !plan.RequiresHumanApproval {
		t.Error("plan must require human approval")
	}
	if len(plan.DecisionLog) == 0 {
		t.Error("decision log must not be empty")
	}
	if len(plan.Allocation) != 2 {
		t.Fatalf("allocations = %d, want 2", len(plan.Allocation))
	}

	byItem := map[string]allocation{}
	for _, a := range plan.Allocation {
		byItem[a.Item] = a
		if a.Allocated > a.Requested {
			t.Errorf("%s allocated %d > requested %d", a.Item, a.Allocated, a.Requested)
		}
	}

	// kits order is respected: kits first in protection order.
	if plan.Allocation[0].Item != "kits" {
		t.Errorf("first allocation = %q, want kits", plan.Allocation[0].Item)
	}

	// kits: usable = 386 - 63 = 323, target 26 -> full allocation.
	if got := byItem["kits"]; got.Allocated != 26 || got.Capped {
		t.Errorf("kits = %+v, want 26 uncapped", got)
	}

	// water: usable = 1240 - 240 = 1000, target 1280 -> stock-limited to 1000.
	if got := byItem["water"]; got.Allocated != 1000 || !got.Capped {
		t.Errorf("water = %+v, want 1000 capped", got)
	}

	if len(plan.Risks) == 0 {
		t.Error("expected a shortfall risk for water")
	}
}

func TestPriorityCeilingReducesAllocation(t *testing.T) {
	in := baseRequest()
	in.Priority = "low"
	in.Needs = []needIn{{Item: "kits", Requested: 100}}
	rec := post(t, in)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body)
	}
	plan := decode(t, rec)
	if got := plan.Allocation[0].Allocated; got != 50 {
		t.Errorf("low priority allocation = %d, want 50", got)
	}
}

func TestUnknownPriorityFallsBackToMedium(t *testing.T) {
	in := baseRequest()
	in.Priority = "whatever"
	in.Needs = []needIn{{Item: "kits", Requested: 100}}
	plan := decode(t, post(t, in))
	if got := plan.Allocation[0].Allocated; got != 70 {
		t.Errorf("medium ceiling allocation = %d, want 70", got)
	}
}

func TestUnknownItemWithholdsAllocation(t *testing.T) {
	in := baseRequest()
	in.Needs = []needIn{{Item: "helicopter", Requested: 2}}
	plan := decode(t, post(t, in))
	if got := plan.Allocation[0].Allocated; got != 0 {
		t.Errorf("allocated %d for unknown item, want 0", got)
	}
	if !plan.Allocation[0].Capped {
		t.Error("unknown item should be marked capped")
	}
}

func TestReserveFloorIsHeld(t *testing.T) {
	in := request{
		Scenario: "flood", Priority: "critical", Destination: "X", People: 10,
		Needs: []needIn{{Item: "food", Requested: 1000}},
		Stock: []stockIn{{Item: "food", Qty: 200, Par: 600}},
	}
	plan := decode(t, post(t, in))
	// usable = 200 - 90 = 110
	if got := plan.Allocation[0].Allocated; got != 110 {
		t.Errorf("allocation = %d, want 110 (reserve floor honoured)", got)
	}
}

func TestDuplicateNeedsAreMerged(t *testing.T) {
	in := baseRequest()
	in.Needs = []needIn{{Item: "water", Requested: 100}, {Item: "water", Requested: 50}}
	plan := decode(t, post(t, in))
	if len(plan.Allocation) != 1 {
		t.Fatalf("allocations = %d, want 1", len(plan.Allocation))
	}
	if got := plan.Allocation[0].Requested; got != 150 {
		t.Errorf("requested = %d, want 150", got)
	}
}

func TestBridgeScenarioUsesAlternateRoute(t *testing.T) {
	in := baseRequest()
	in.Scenario = "bridge outage"
	plan := decode(t, post(t, in))
	if plan.Route.Strategy != "Southern alternate" {
		t.Errorf("strategy = %q", plan.Route.Strategy)
	}
}

func TestValidationRejectsBadInput(t *testing.T) {
	cases := map[string]request{
		"missing destination": func() request { r := baseRequest(); r.Destination = "  "; return r }(),
		"no needs":            func() request { r := baseRequest(); r.Needs = nil; return r }(),
		"zero requested":      func() request { r := baseRequest(); r.Needs = []needIn{{Item: "water", Requested: 0}}; return r }(),
		"negative stock":      func() request { r := baseRequest(); r.Stock = []stockIn{{Item: "water", Qty: -5, Par: 10}}; return r }(),
		"people out of range": func() request { r := baseRequest(); r.People = 999999; return r }(),
	}
	for name, in := range cases {
		t.Run(name, func(t *testing.T) {
			if rec := post(t, in); rec.Code != http.StatusBadRequest {
				t.Fatalf("status = %d, want 400", rec.Code)
			}
		})
	}
}

func TestRejectsUnknownJSONFields(t *testing.T) {
	req := httptest.NewRequest(http.MethodPost, "/api/dispatch", bytes.NewReader([]byte(`{"destination":"x","needs":[{"item":"water","requested":1}],"surprise":true}`)))
	rec := httptest.NewRecorder()
	Handler(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", rec.Code)
	}
}

func TestMethodNotAllowed(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/api/dispatch", nil)
	rec := httptest.NewRecorder()
	Handler(rec, req)
	if rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("status = %d, want 405", rec.Code)
	}
	if rec.Header().Get("Allow") != http.MethodPost {
		t.Errorf("Allow = %q", rec.Header().Get("Allow"))
	}
}

func TestDeterministicOutput(t *testing.T) {
	first := decode(t, post(t, baseRequest()))
	second := decode(t, post(t, baseRequest()))
	if len(first.Allocation) != len(second.Allocation) {
		t.Fatal("allocation length differs between runs")
	}
	for i := range first.Allocation {
		if first.Allocation[i] != second.Allocation[i] {
			t.Fatalf("allocation %d differs: %+v vs %+v", i, first.Allocation[i], second.Allocation[i])
		}
	}
}
