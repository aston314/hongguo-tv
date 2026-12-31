//go:build windows

package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestWindowsShellOpenUpdateDirectory(t *testing.T) {
	if os.Getenv("HONGGUO_WINDOWS_WEBVIEW_TEST") != "1" {
		t.Skip("requires an interactive Windows runner")
	}
	dir := filepath.Join(t.TempDir(), "下载 ZIP space")
	if err := os.MkdirAll(dir, 0755); err != nil {
		t.Fatal(err)
	}
	if err := desktopOpenUpdateDirectory(dir); err != nil {
		t.Fatalf("Windows shell rejected existing Unicode folder: %v", err)
	}
	// ShellExecute reports dispatch, not proof that the user can see the window.
}
