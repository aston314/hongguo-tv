package main

import (
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

// Small in-memory status ledger; no URLs, titles, account data or error bodies.
type mediaDiagnosticRecord struct {
	Status int
	At     time.Time
}

var mediaDiagnostics = struct {
	sync.Mutex
	items map[string]mediaDiagnosticRecord
}{items: make(map[string]mediaDiagnosticRecord)}

func recordMediaDiagnostic(token string, status int) {
	if !miniReelCacheTokenRE.MatchString(token) {
		return
	}
	mediaDiagnostics.Lock()
	defer mediaDiagnostics.Unlock()
	now := time.Now()
	for key, item := range mediaDiagnostics.items {
		if now.Sub(item.At) > 30*time.Minute {
			delete(mediaDiagnostics.items, key)
		}
	}
	if _, exists := mediaDiagnostics.items[token]; !exists && len(mediaDiagnostics.items) >= 24 {
		var oldest string
		var when time.Time
		for key, item := range mediaDiagnostics.items {
			if oldest == "" || item.At.Before(when) {
				oldest, when = key, item.At
			}
		}
		delete(mediaDiagnostics.items, oldest)
	}
	mediaDiagnostics.items[token] = mediaDiagnosticRecord{Status: status, At: now}
}

type diagnosticMediaWriter struct {
	http.ResponseWriter
	token string
	wrote bool
}

func (w *diagnosticMediaWriter) WriteHeader(status int) {
	if !w.wrote {
		w.wrote = true
		recordMediaDiagnostic(w.token, status)
	}
	w.ResponseWriter.WriteHeader(status)
}
func (w *diagnosticMediaWriter) Write(p []byte) (int, error) {
	if !w.wrote {
		w.WriteHeader(http.StatusOK)
	}
	return w.ResponseWriter.Write(p)
}
func (w *diagnosticMediaWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }

// These are estimates of the cache index and process heap, not total device
// memory. Capture only on the explicit diagnostic endpoint, never per frame.
type playbackCacheDiagnostic struct {
	DiskBytes     int64 `json:"disk_bytes"`
	RangeBytes    int64 `json:"range_bytes"`
	FullEntries   int   `json:"full_entries"`
	RangeEntries  int   `json:"range_entries"`
	ActiveReaders int   `json:"active_readers"`
	Preparing     int   `json:"preparing"`
}

func snapshotPlaybackCache() playbackCacheDiagnostic {
	miniReelState.Lock()
	defer miniReelState.Unlock()
	var out playbackCacheDiagnostic
	for _, job := range miniReelState.jobs {
		out.ActiveReaders += job.Readers
		if job.Ready == nil || !isMiniReelReady(job.Ready) {
			out.Preparing++
			continue
		}
		if job.Err != nil {
			continue
		}
		if job.Range != nil {
			out.RangeEntries++
			out.RangeBytes += miniReelRangeMemorySize(job.Range)
		}
		if job.Path != "" {
			out.FullEntries++
			out.DiskBytes += miniReelDirectorySize(filepath.Dir(job.Path))
		}
	}
	return out
}

type playbackDiagnosticResponse struct {
	Version            string                  `json:"version"`
	OS                 string                  `json:"os"`
	Arch               string                  `json:"arch"`
	MediaPrepared      bool                    `json:"media_prepared"`
	MediaMode          string                  `json:"media_mode,omitempty"`
	MediaBytes         int64                   `json:"media_bytes"`
	MediaHTTPStatus    int                     `json:"media_http_status"`
	MediaAgeSeconds    int                     `json:"media_age_seconds"`
	MediaResolveMS     int64                   `json:"media_resolve_ms,omitempty"`
	MediaDownloadMS    int64                   `json:"media_download_ms,omitempty"`
	MediaDecryptMS     int64                   `json:"media_decrypt_ms,omitempty"`
	MediaRangeInitMS   int64                   `json:"media_range_init_ms,omitempty"`
	Cache              playbackCacheDiagnostic `json:"cache"`
	CoreHeapBytes      uint64                  `json:"core_heap_bytes"`
	CoreHeapInUseBytes uint64                  `json:"core_heap_in_use_bytes"`
	CoreGoroutines     int                     `json:"core_goroutines"`
}

func (s *server) playbackDiagnostics(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	result := playbackDiagnosticResponse{Version: version, OS: runtime.GOOS, Arch: runtime.GOARCH}
	path := r.URL.Query().Get("media")
	if path != "" {
		const prefix = "/minireel-proxy/media/"
		name := strings.TrimPrefix(path, prefix)
		if !strings.HasPrefix(path, prefix) || !miniReelCacheFileRE.MatchString(name) {
			writeError(w, http.StatusBadRequest, "invalid local media path")
			return
		}
		token := strings.TrimSuffix(name, ".mp4")
		miniReelState.Lock()
		job := miniReelState.jobs[token]
		var file string
		if job != nil && isMiniReelReady(job.Ready) && job.Err == nil {
			file = job.Path
			result.MediaMode = job.Mode
			result.MediaResolveMS = job.ResolveMS
			result.MediaDownloadMS = job.DownloadMS
			result.MediaDecryptMS = job.DecryptMS
			result.MediaRangeInitMS = job.RangeInitMS
			if job.Range != nil {
				result.MediaPrepared = true
				result.MediaBytes = int64(len(job.Range.Prefix))
			}
		}
		miniReelState.Unlock()
		if file != "" {
			if stat, err := os.Stat(file); err == nil && stat.Mode().IsRegular() {
				result.MediaPrepared = true
				result.MediaBytes = stat.Size()
			}
		}
		mediaDiagnostics.Lock()
		item, ok := mediaDiagnostics.items[token]
		mediaDiagnostics.Unlock()
		if ok && time.Since(item.At) <= 30*time.Minute {
			result.MediaHTTPStatus = item.Status
			result.MediaAgeSeconds = int(time.Since(item.At).Seconds())
		}
	}
	result.Cache = snapshotPlaybackCache()
	var memory runtime.MemStats
	runtime.ReadMemStats(&memory)
	result.CoreHeapBytes, result.CoreHeapInUseBytes = memory.HeapAlloc, memory.HeapInuse
	result.CoreGoroutines = runtime.NumGoroutine()
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "data": result})
}
