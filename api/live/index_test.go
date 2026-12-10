package handler

import (
	"net/http/httptest"
	"testing"
)

func TestLiveRejectsUnknownFeed(t *testing.T) {
	req := httptest.NewRequest("GET", "/api/live?feed=arbitrary", nil)
	rec := httptest.NewRecorder()
	Handler(rec, req)
	if rec.Code != 400 {
		t.Fatalf("status = %d, want 400", rec.Code)
	}
}

func TestLiveRequiresGet(t *testing.T) {
	req := httptest.NewRequest("POST", "/api/live?feed=weather", nil)
	rec := httptest.NewRecorder()
	Handler(rec, req)
	if rec.Code != 405 {
		t.Fatalf("status = %d, want 405", rec.Code)
	}
}
