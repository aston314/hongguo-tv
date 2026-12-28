package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestDesktopCachePreferenceMigrationAndReset(t *testing.T) {
	data := t.TempDir()
	original := filepath.Join(t.TempDir(), "HongguoDesktop", "media")
	parent := t.TempDir()
	target, err := prepareDesktopCustomCache(parent)
	if err != nil {
		t.Fatal(err)
	}
	canonical, _ := filepath.EvalSymlinks(parent)
	if filepath.Dir(target) != canonical || filepath.Base(target) != desktopCacheChild {
		t.Fatal(target)
	}
	if err = updateDesktopMediaCachePreference(data, target, original); err != nil {
		t.Fatal(err)
	}
	cfg := readDesktopMediaCachePreferences(data)
	if cfg.Directory != target || len(cfg.Previous) != 1 || cfg.Previous[0] != original {
		t.Fatalf("%+v", cfg)
	}
	if err = updateDesktopMediaCachePreference(data, "", original); err != nil {
		t.Fatal(err)
	}
	cfg = readDesktopMediaCachePreferences(data)
	if cfg.Directory != "" || len(cfg.Previous) != 1 || cfg.Previous[0] != target {
		t.Fatalf("%+v", cfg)
	}
}

func TestDesktopCustomCacheRejectsMissingOrReplacedDirectory(t *testing.T) {
	parent := t.TempDir()
	dir, err := prepareDesktopCustomCache(parent)
	if err != nil {
		t.Fatal(err)
	}
	if !existingDesktopCustomCache(dir) {
		t.Fatal("valid marked directory rejected")
	}
	if err := os.Remove(filepath.Join(dir, desktopCacheMarker)); err != nil {
		t.Fatal(err)
	}
	if existingDesktopCustomCache(dir) {
		t.Fatal("unmarked directory accepted")
	}
	if err := os.Remove(dir); err != nil {
		t.Fatal(err)
	}
	if existingDesktopCustomCache(dir) {
		t.Fatal("missing directory accepted")
	}
}

func TestDesktopCacheDoesNotAdoptUserData(t *testing.T) {
	parent := t.TempDir()
	dir := filepath.Join(parent, desktopCacheChild)
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(dir, "my-file.txt")
	if err := os.WriteFile(file, []byte("private"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := prepareDesktopCustomCache(parent); err == nil {
		t.Fatal("adopted non-owned folder")
	}
	if _, err := os.Stat(file); err != nil {
		t.Fatal(err)
	}
}
