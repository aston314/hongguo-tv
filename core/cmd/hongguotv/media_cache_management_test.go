package main

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestDesktopMediaCacheClearPreservesActiveWork(t *testing.T) {
	isolatedMediaJobs(t)
	base := t.TempDir()
	root := filepath.Join(base, "minireel-go-test")
	if err := os.Mkdir(root, 0700); err != nil {
		t.Fatal(err)
	}
	miniReelState.root = root
	add := func(i int, ready bool, readers, waiters int) string {
		token := fmt.Sprintf("%024x", i)
		dir := filepath.Join(root, token)
		if err := os.Mkdir(dir, 0700); err != nil {
			t.Fatal(err)
		}
		file := filepath.Join(dir, token+".mp4")
		if err := os.WriteFile(file, []byte("media"), 0600); err != nil {
			t.Fatal(err)
		}
		signal := make(chan struct{})
		if ready {
			close(signal)
		} else {
			t.Cleanup(func() { close(signal) })
		}
		miniReelState.jobs[token] = &miniReelMediaJob{Ready: signal, Path: file, Readers: readers, Waiters: waiters}
		return file
	}
	idle := add(1, true, 0, 0)
	reader := add(2, true, 1, 0)
	waiter := add(3, true, 0, 1)
	pending := add(4, false, 0, 0)
	older := filepath.Join(base, "account.json")
	if err := os.WriteFile(older, []byte("keep"), 0600); err != nil {
		t.Fatal(err)
	}
	got, err := managedMediaCacheStatus(true)
	if err != nil || got.RemovedJobs != 1 || got.ActiveJobs != 3 || got.DiskBytes != 15 {
		t.Fatalf("status %+v, %v", got, err)
	}
	if _, err = os.Stat(idle); !os.IsNotExist(err) {
		t.Fatal("idle file not removed", err)
	}
	for _, p := range []string{reader, waiter, pending, older} {
		if _, err = os.Stat(p); err != nil {
			t.Fatal("removed protected data", p, err)
		}
	}
}

func TestDesktopMediaCachePreviousOnlyOwnedFolders(t *testing.T) {
	t.Setenv("HONGGUO_DESKTOP_MEDIA_CACHE", "1")
	current := filepath.Join(t.TempDir(), "HongguoDesktop-media")
	customParent, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	custom := filepath.Join(customParent, "HongguoDesktop-media")
	unknown := filepath.Join(t.TempDir(), "HongguoDesktop-media")
	for _, dir := range []string{current, custom, unknown} {
		if err := os.Mkdir(dir, 0700); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(custom, ".hongguo-media-cache"), []byte("hongguo-desktop-media-v1\n"), 0600); err != nil {
		t.Fatal(err)
	}
	legacy := filepath.Join(t.TempDir(), "HongguoDesktop", "media")
	paths, _ := json.Marshal([]string{current, custom, unknown, legacy, custom, "relative/media"})
	t.Setenv("HONGGUO_DESKTOP_PREVIOUS_CACHE", string(paths))
	got := previousDesktopCacheBases(current)
	if len(got) != 2 || got[0] != custom || got[1] != legacy {
		t.Fatalf("unexpected previous roots %v", got)
	}
}

func TestDesktopMediaCacheEndpointRejectsNonDesktopAndCrossOrigin(t *testing.T) {
	s := &server{}
	req := httptest.NewRequest("POST", "http://127.0.0.1/api/v1/playback/media-cache", nil)
	req.RemoteAddr = "127.0.0.1:9000"
	t.Setenv("HONGGUO_DESKTOP_MEDIA_CACHE", "")
	w := httptest.NewRecorder()
	s.mediaCache(w, req)
	if w.Code != 404 {
		t.Fatal(w.Code)
	}
	t.Setenv("HONGGUO_DESKTOP_MEDIA_CACHE", "1")
	w = httptest.NewRecorder()
	s.mediaCache(w, req)
	if w.Code != 403 {
		t.Fatal(w.Code)
	}
	req.Header.Set("X-Hongguo-Cache-Action", "clear-idle")
	req.Header.Set("Origin", "https://untrusted.invalid")
	w = httptest.NewRecorder()
	s.mediaCache(w, req)
	if w.Code != 403 {
		t.Fatal(w.Code)
	}
}

func TestOldEmptyWindowsLeaseRequiresAge(t *testing.T) {
	base := t.TempDir()
	root := filepath.Join(base, "minireel-go-legacy-marked")
	if err := os.Mkdir(root, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, ".core-lease"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	if expiredLegacyMediaRoot(root) {
		t.Fatal("recent root was considered expired")
	}
	if err := filepath.WalkDir(root, func(path string, _ os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		old := time.Now().Add(-miniReelTTL - time.Minute)
		return os.Chtimes(path, old, old)
	}); err != nil {
		t.Fatal(err)
	}
	if !expiredLegacyMediaRoot(root) {
		t.Fatal("old empty marker tree was not eligible")
	}
	cleanupMediaCacheRoots(base, "", true)
	if _, err := os.Stat(root); !os.IsNotExist(err) {
		t.Fatal("inactive marked root retained", err)
	}
}
