package handler

import (
	"net/http/httptest"
	"strings"
	"testing"
)

func TestHandlerPlansBridgeAlternate(t *testing.T) {
	req := httptest.NewRequest("POST", "/api/dispatch", strings.NewReader(`{"scenario":"bridge","destination":"Vijayawada General"}`))
	rec := httptest.NewRecorder()
	Handler(rec, req)
	if rec.Code != 200 {
		t.Fatalf("status = %d, body=%s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "Southern alternate") || !strings.Contains(rec.Body.String(), "53 min") {
		t.Fatalf("unexpected plan: %s", rec.Body.String())
	}
}

func TestHandlerRejectsMissingDestination(t *testing.T) {
	req := httptest.NewRequest("POST", "/api/dispatch", strings.NewReader(`{"scenario":"flood"}`))
	rec := httptest.NewRecorder()
	Handler(rec, req)
	if rec.Code != 400 {
		t.Fatalf("status = %d, want 400", rec.Code)
	}
}
