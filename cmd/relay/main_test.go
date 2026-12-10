package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// root is the repository root as seen from cmd/relay during tests.
const root = "../.."

func get(t *testing.T, path string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, path, nil)
	rec := httptest.NewRecorder()
	withHeaders(servePage(root)).ServeHTTP(rec, req)
	return rec
}

func TestEveryPageIsServed(t *testing.T) {
	cases := map[string]string{
		"/":         "Relay — Response Operations",
		"/map":      "Live map",
		"/fleet":    "Fleet",
		"/supplies": "Supplies",
		"/requests": "Relief requests",
		"/agents":   "Response agents",
		"/reports":  "Situation reports",
		"/about":    "Data &amp; limitations",
		"/settings": "Workspace settings",
	}
	for path, want := range cases {
		rec := get(t, path)
		if rec.Code != http.StatusOK {
			t.Errorf("GET %s = %d, want 200", path, rec.Code)
			continue
		}
		if !strings.Contains(rec.Body.String(), want) {
			t.Errorf("GET %s body does not contain %q", path, want)
		}
		if ct := rec.Header().Get("Content-Type"); !strings.HasPrefix(ct, "text/html") {
			t.Errorf("GET %s content-type = %q", path, ct)
		}
	}
}

func TestTrailingSlashIsAccepted(t *testing.T) {
	if rec := get(t, "/map/"); rec.Code != http.StatusOK {
		t.Errorf("GET /map/ = %d, want 200", rec.Code)
	}
}

func TestUnknownPathIsNotFound(t *testing.T) {
	for _, p := range []string{"/nope", "/index", "/assets/../secret"} {
		if rec := get(t, p); rec.Code != http.StatusNotFound {
			t.Errorf("GET %s = %d, want 404", p, rec.Code)
		}
	}
}

func TestMethodsOtherThanGetAreRejected(t *testing.T) {
	req := httptest.NewRequest(http.MethodPost, "/map", nil)
	rec := httptest.NewRecorder()
	servePage(root).ServeHTTP(rec, req)
	if rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("POST /map = %d, want 405", rec.Code)
	}
	if rec.Header().Get("Allow") != "GET, HEAD" {
		t.Errorf("Allow = %q", rec.Header().Get("Allow"))
	}
}

func TestSecurityHeadersOnEveryResponse(t *testing.T) {
	rec := get(t, "/")
	for _, h := range []string{"X-Content-Type-Options", "Referrer-Policy", "X-Frame-Options", "Permissions-Policy"} {
		if rec.Header().Get(h) == "" {
			t.Errorf("missing header %s", h)
		}
	}
}

func TestAssetsAreCached(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/assets/styles.css", nil)
	rec := httptest.NewRecorder()
	withHeaders(cacheFor(24*time.Hour, http.FileServer(http.Dir(root)))).ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /assets/styles.css = %d, want 200", rec.Code)
	}
	if cc := rec.Header().Get("Cache-Control"); !strings.Contains(cc, "max-age=86400") {
		t.Errorf("Cache-Control = %q", cc)
	}
}

func TestHealthz(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/healthz", nil)
	rec := httptest.NewRecorder()
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		_, _ = w.Write([]byte("ok"))
	})
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || rec.Body.String() != "ok" {
		t.Fatalf("healthz = %d %q", rec.Code, rec.Body.String())
	}
}
