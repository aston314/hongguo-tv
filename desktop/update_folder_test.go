package main

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestOpenReadyUpdateFolderKeepsVerifiedPath(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "下载 ZIP test folder")
	if err := os.MkdirAll(dir, 0755); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(dir, "hongguo-update.zip")
	if err := os.WriteFile(file, []byte("fixture"), 0600); err != nil {
		t.Fatal(err)
	}
	u := &desktopUpdater{status: updateStatus{State: "ready", File: file, LatestCode: 3, Downloaded: 7}}
	u.openReadyFolder(func(got string) error {
		if got != dir {
			t.Fatalf("folder=%q", got)
		}
		return errors.New("shell rejected")
	})
	s := u.snapshot()
	if s.State != "ready" || s.File != file || s.Downloaded != 7 || !strings.Contains(s.Message, "完整路径") {
		t.Fatalf("lost ready file: %+v", s)
	}
	u.openReadyFolder(func(got string) error {
		if got != dir {
			t.Fatalf("folder=%q", got)
		}
		return nil
	})
	if strings.Contains(u.snapshot().Message, "无法打开") {
		t.Fatal("stale error after shell acceptance")
	}
	u.openReadyFolder(func(string) error {
		u.mu.Lock()
		u.status.State = "downloading"
		u.status.File = ""
		u.status.Message = "new download"
		u.mu.Unlock()
		return errors.New("old request")
	})
	if u.snapshot().Message != "new download" {
		t.Fatal("stale shell result replaced a new download")
	}
}
func TestOpenReadyUpdateFolderMissingOrNotReady(t *testing.T) {
	u := &desktopUpdater{status: updateStatus{State: "available", File: filepath.Join(t.TempDir(), "no.zip")}}
	open := func(string) error { t.Fatal("unverified or missing ZIP must not open"); return nil }
	u.openReadyFolder(open)
	u.status.State = "ready"
	u.status.Downloaded = 4
	u.openReadyFolder(open)
	s := u.snapshot()
	if s.State != "available" || s.File != "" || s.Downloaded != 0 {
		t.Fatalf("missing file: %+v", s)
	}
}
