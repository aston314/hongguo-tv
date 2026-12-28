package main

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
)

// Desktop passes only directories created for this application's media cache.
// Never use the user configuration directory, WebView profile, or a path from
// an HTTP request as a deletion target.
func previousDesktopCacheBases(current string) []string {
	if os.Getenv("HONGGUO_DESKTOP_MEDIA_CACHE") != "1" {
		return nil
	}
	var previous []string
	if json.Unmarshal([]byte(os.Getenv("HONGGUO_DESKTOP_PREVIOUS_CACHE")), &previous) != nil {
		return nil
	}
	out := make([]string, 0, len(previous))
	seen := map[string]bool{filepath.Clean(current): true}
	for _, base := range previous {
		if !filepath.IsAbs(base) {
			continue
		}
		base = filepath.Clean(base)
		if seen[base] {
			continue
		}
		if filepath.Base(base) == "HongguoDesktop-media" {
			info, err := os.Lstat(base)
			if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
				continue
			}
			resolved, err := filepath.EvalSymlinks(base)
			if err != nil || !strings.EqualFold(filepath.Clean(resolved), base) {
				continue
			}
			marker := filepath.Join(base, ".hongguo-media-cache")
			info, err = os.Lstat(marker)
			if err != nil || !info.Mode().IsRegular() || info.Size() != int64(len("hongguo-desktop-media-v1\n")) {
				continue
			}
			data, err := os.ReadFile(marker)
			if err != nil || string(data) != "hongguo-desktop-media-v1\n" {
				continue
			}
		} else if !(filepath.Base(base) == "media" && filepath.Base(filepath.Dir(base)) == "HongguoDesktop") {
			continue
		}
		seen[base] = true
		out = append(out, base)
	}
	return out
}

func cleanupPreviousDesktopCacheRoots(current string) {
	for _, base := range previousDesktopCacheBases(current) {
		cleanupMediaCacheRoots(base, "", true)
	}
}

type mediaCacheStatus struct {
	OK          bool   `json:"ok"`
	Directory   string `json:"directory"`
	DiskBytes   int64  `json:"disk_bytes"`
	StaleBytes  int64  `json:"previous_bytes"`
	BudgetBytes int64  `json:"budget_bytes"`
	ActiveJobs  int    `json:"active_jobs"`
	RemovedJobs int    `json:"removed_jobs"`
}

func mediaCacheBaseSize(base, exclude string) int64 {
	var bytes int64
	entries, err := os.ReadDir(base)
	if err != nil {
		return 0
	}
	for _, entry := range entries {
		if !entry.IsDir() || entry.Type()&os.ModeSymlink != 0 || !strings.HasPrefix(entry.Name(), "minireel-go-") {
			continue
		}
		path := filepath.Join(base, entry.Name())
		if path == exclude {
			continue
		}
		if !validMediaCacheRoot(path, false) {
			continue
		}
		bytes += miniReelDirectorySize(path)
	}
	return bytes
}

func managedMediaCacheStatus(clear bool) (mediaCacheStatus, error) {
	if err := ensureMiniReelRoot(); err != nil {
		return mediaCacheStatus{}, err
	}
	miniReelState.Lock()
	defer miniReelState.Unlock()
	root := miniReelState.root
	base := filepath.Dir(root)
	result := mediaCacheStatus{OK: true, Directory: base, BudgetBytes: miniReelMaxCache}
	if clear {
		if miniReelState.lease != nil {
			cleanupMediaCacheRoots(base, root, true)
			cleanupPreviousDesktopCacheRoots(base)
		}
		// The existing job lock owns the reader/waiter counts. Retire only
		// completed, idle jobs; never unlink an in-flight file or range index.
		for token, job := range miniReelState.jobs {
			if job.Ready == nil || !isMiniReelReady(job.Ready) || job.Waiters > 0 || job.Readers > 0 {
				continue
			}
			if !miniReelCacheTokenRE.MatchString(token) {
				continue
			}
			dir := filepath.Join(root, token)
			if err := os.RemoveAll(dir); err != nil {
				continue
			}
			delete(miniReelState.jobs, token)
			result.RemovedJobs++
		}
	}
	for _, job := range miniReelState.jobs {
		if job.Ready == nil || !isMiniReelReady(job.Ready) || job.Waiters > 0 || job.Readers > 0 {
			result.ActiveJobs++
		}
	}
	result.DiskBytes = mediaCacheBaseSize(base, "")
	result.StaleBytes = mediaCacheBaseSize(base, root)
	for _, prior := range previousDesktopCacheBases(base) {
		bytes := mediaCacheBaseSize(prior, "")
		result.StaleBytes += bytes
		result.DiskBytes += bytes
	}
	return result, nil
}

func (s *server) mediaCache(w http.ResponseWriter, r *http.Request) {
	if os.Getenv("HONGGUO_DESKTOP_MEDIA_CACHE") != "1" {
		writeError(w, http.StatusNotFound, "桌面媒体缓存管理不可用")
		return
	}
	if r.Method != http.MethodGet && r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	// Private loopback route plus an explicit intent header; ordinary browser
	// form requests and cross-origin calls cannot initiate deletion.
	if !privateLocalRequest(r) || r.Method == http.MethodPost && r.Header.Get("X-Hongguo-Cache-Action") != "clear-idle" {
		writeError(w, http.StatusForbidden, "不允许清理缓存")
		return
	}
	status, err := managedMediaCacheStatus(r.Method == http.MethodPost)
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, "媒体缓存目录暂不可用")
		return
	}
	writeJSON(w, http.StatusOK, status)
}
