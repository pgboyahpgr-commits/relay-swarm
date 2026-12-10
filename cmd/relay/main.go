// Command relay serves the Relay console and its two JSON endpoints from a
// single binary, which is how it runs on Cloud Run.
//
// The same tree also deploys to Vercel, where api/dispatch.go and
// api/live/index.go become serverless functions. This binary is the Cloud Run
// entry point: it adds static hosting with the clean URLs the pages link to.
package main

import (
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	dispatch "relay-response/api"
	live "relay-response/api/live"
)

// pages maps a clean URL to the file that serves it.
var pages = map[string]string{
	"/":         "index.html",
	"/map":      "map.html",
	"/fleet":    "fleet.html",
	"/supplies": "supplies.html",
	"/requests": "requests.html",
	"/agents":   "agents.html",
	"/reports":  "reports.html",
	"/about":    "about.html",
	"/settings": "settings.html",
}

func main() {
	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}

	root := os.Getenv("RELAY_ROOT")
	if root == "" {
		root = "."
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/api/live", live.Handler)
	mux.HandleFunc("/api/dispatch", dispatch.Handler)
	mux.Handle("/assets/", cacheFor(24*time.Hour, http.FileServer(http.Dir(root))))
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		_, _ = w.Write([]byte("ok"))
	})
	mux.HandleFunc("/", servePage(root))

	srv := &http.Server{
		Addr:              ":" + port,
		Handler:           withHeaders(mux),
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       60 * time.Second,
	}

	log.Printf("relay listening on :%s (root %s)", port, root)
	if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatalf("relay stopped: %v", err)
	}
}

// servePage resolves clean URLs (/map -> map.html) and falls back to a real 404.
func servePage(root string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.Header().Set("Allow", "GET, HEAD")
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}

		clean := strings.TrimSuffix(r.URL.Path, "/")
		if clean == "" {
			clean = "/"
		}

		name, ok := pages[clean]
		if !ok {
			// Unknown path: say so rather than serve the command centre under a
			// URL that does not exist.
			http.NotFound(w, r)
			return
		}

		full := filepath.Join(root, name)
		if _, err := os.Stat(full); err != nil {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache")
		http.ServeFile(w, r, full)
	}
}

func cacheFor(d time.Duration, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "public, max-age="+strconv.Itoa(int(d.Seconds()))+", stale-while-revalidate=86400")
		next.ServeHTTP(w, r)
	})
}

// withHeaders mirrors the security headers declared in vercel.json so both
// deployments behave the same.
func withHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "strict-origin-when-cross-origin")
		h.Set("X-Frame-Options", "SAMEORIGIN")
		h.Set("Permissions-Policy", "geolocation=(self), notifications=(self), camera=(), microphone=()")
		next.ServeHTTP(w, r)
	})
}
