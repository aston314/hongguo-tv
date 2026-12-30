package main

import (
	"crypto/sha256"
	"encoding/hex"
	"strings"
	"testing"
)

func TestAutomaticQualityPrefers1080AndFallsBackToAvailable(t *testing.T) {
	renditions := []miniReelOption{{Height: 480, Quality: "480P"}, {Height: 2160, Quality: "2160P"}, {Height: 720, Quality: "720P"}, {Height: 1080, Quality: "1080P"}}
	for _, tc := range []struct {
		name     string
		choices  []miniReelOption
		request  string
		fallback bool
		want     string
	}{
		{"auto chooses 1080", renditions, "", false, "1080P"},
		{"auto falls to 720", renditions[:3], "", false, "720P"},
		{"auto can play 480", renditions[:1], "", false, "480P"},
		{"manual 720 preserved", renditions, "720P", false, "720P"},
		{"manual 2160 preserved", renditions, "2160P", false, "2160P"},
		{"missing manual falls back if allowed", renditions[:3], "1080P", true, "720P"},
		{"missing manual remains strict", renditions[:3], "1080P", false, ""},
		{"missing 720 favors 480 over available 1080", []miniReelOption{renditions[0], renditions[3]}, "720P", true, "480P"},
		{"only higher manual fallback chooses lowest", []miniReelOption{renditions[1], renditions[3]}, "720P", true, "1080P"},
		{"manual high preference chooses highest lower", []miniReelOption{renditions[0], renditions[2], renditions[3]}, "2160P", true, "1080P"},
		{"only higher rendition retains compatibility", renditions[1:2], "", false, "2160P"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := selectMiniReelQuality(tc.choices, tc.request, tc.fallback)
			if tc.want == "" {
				if err == nil {
					t.Fatal("expected strict missing-quality error")
				}
				return
			}
			if err != nil || got.Quality != tc.want {
				t.Fatalf("got %q, err=%v, want %q", got.Quality, err, tc.want)
			}
		})
	}
}

func TestAutomatic1080InvalidatesOnlyChangedCacheSelection(t *testing.T) {
	old := func(quality, fallback string) string {
		d := sha256.Sum256([]byte(strings.Join([]string{"v3", "123", "456", quality, fallback, "range", "default", "1004"}, "\x00")))
		return hex.EncodeToString(d[:])[:24]
	}
	if miniReelCacheToken("123", "456", "", true, "range") == old("", "true") {
		t.Fatal("old AUTO key reused")
	}
	if miniReelCacheToken("123", "456", "1080P", true, "range") == old("1080P", "true") {
		t.Fatal("old fallback key reused")
	}
	previousFallback := sha256.Sum256([]byte(strings.Join([]string{"v3-auto1080", "123", "456", "720P", "true", "range", "default", "1004"}, "\x00")))
	if miniReelCacheToken("123", "456", "720P", true, "range") == hex.EncodeToString(previousFallback[:])[:24] {
		t.Fatal("manual fallback reused prior AUTO cache")
	}
	if miniReelCacheToken("123", "456", "720P", false, "range") != old("720P", "false") {
		t.Fatal("strict manual key changed")
	}
	if miniReelCacheToken("123", "456", "AUTO", true, "range") != miniReelCacheToken("123", "456", "", true, "range") {
		t.Fatal("AUTO alias diverged")
	}
}
