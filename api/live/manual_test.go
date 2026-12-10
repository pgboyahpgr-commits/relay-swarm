package handler

import (
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
)

// TestManualAlerts hits the real upstreams; run with RELAY_LIVE=1.
func TestManualAlerts(t *testing.T) {
	if os.Getenv("RELAY_LIVE") != "1" {
		t.Skip("set RELAY_LIVE=1 to call the live alert upstreams")
	}
	req := httptest.NewRequest(http.MethodGet, "/api/live?feed=alerts", nil)
	rec := httptest.NewRecorder()
	Handler(rec, req)
	t.Logf("status=%d cache=%q body=%s", rec.Code, rec.Header().Get("Cache-Control"), rec.Body.String()[:min(600, rec.Body.Len())])

	list, err := eonetAlerts(req.Context())
	if err != nil {
		t.Fatalf("eonet fallback: %v", err)
	}
	t.Logf("eonet events=%d first=%+v", len(list), list[0])
}
