package main

import (
	"net/http/httptest"
	"strings"
	"testing"
)

func TestDesktopLocaleMirrorAndNativeText(t *testing.T) {
	host := newCoreHost()
	host.dataDir = t.TempDir()
	var title string
	host.onLocaleChanged(func(locale string) { title = desktopText(locale, "红果短剧") })
	for _, tc := range []struct {
		method, origin, body string
		want                 int
	}{
		{"GET", "", "", 405},
		{"POST", "https://evil.example", `"ja-JP"`, 403},
		{"POST", "http://wails.localhost", `"en-US"`, 400},
		{"POST", "http://wails.localhost", `"zh-TW"`, 204},
	} {
		req := httptest.NewRequest(tc.method, "http://wails.localhost/desktop/locale", strings.NewReader(tc.body))
		if tc.origin != "" {
			req.Header.Set("Origin", tc.origin)
		}
		response := httptest.NewRecorder()
		host.proxy(response, req)
		if response.Code != tc.want {
			t.Fatalf("%s %s: got %d want %d", tc.method, tc.body, response.Code, tc.want)
		}
	}
	if title != "紅果短劇" {
		t.Fatalf("window title %q", title)
	}
	relaunched := newCoreHost()
	relaunched.dataDir = host.dataDir
	relaunched.loadLocale()
	if got := relaunched.currentLocale(); got != "zh-TW" {
		t.Fatalf("relaunch locale %q", got)
	}
	if got := desktopText(relaunched.currentLocale(), "退出红果短剧"); got != "退出紅果短劇" {
		t.Fatal(got)
	}
	if got := desktopText("ja-JP", "发现新版本 0.2.217，可下载更新 ZIP。"); !strings.Contains(got, "0.2.217") || strings.Contains(got, "下载") {
		t.Fatal(got)
	}
}

func TestDesktopLocaleWithoutCoreHost(t *testing.T) {
	var host *coreHost
	if got := host.currentLocale(); got != "zh-CN" {
		t.Fatalf("nil host locale %q", got)
	}
}
