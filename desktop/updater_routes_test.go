package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestDesktopSuccessfulRouteMemoryIsSeparateAndPersists(t *testing.T) {
	m, zip := updateFixture(t, "windows-amd64")
	manifest, _ := json.Marshal(m)
	dir := t.TempDir()
	u := newDesktopUpdater(1, dir, t.TempDir(), "windows-amd64")
	defer u.close()
	var mu sync.Mutex
	var full []string
	u.client.Transport = updateTransport(func(r *http.Request) (*http.Response, error) {
		isManifest := r.URL.String() == desktopManifestURL || bytes.Contains([]byte(r.URL.String()), []byte("desktop-update-v2.json"))
		expected := "gh-proxy.org"
		data := manifest
		if !isManifest {
			expected, data = "v4.gh-proxy.org", zip
		}
		if r.Header.Get("Range") == "" {
			mu.Lock()
			full = append(full, r.URL.Host)
			mu.Unlock()
		}
		if r.URL.Host != expected {
			return response(r, 502, nil), nil
		}
		return response(r, 200, data), nil
	})
	u.check()
	waitUpdater(t, u)
	if u.snapshot().State != "available" {
		t.Fatal(u.snapshot())
	}
	u.download()
	waitUpdater(t, u)
	if u.snapshot().State != "ready" {
		t.Fatal(u.snapshot())
	}
	if got := u.rememberedRoute(true); got != "https://gh-proxy.org/" {
		t.Fatal(got)
	}
	if got := u.rememberedRoute(false); got != "https://v4.gh-proxy.org/" {
		t.Fatal(got)
	}
	mu.Lock()
	if len(full) < 4 || len(full) > 5 || full[len(full)-1] != "v4.gh-proxy.org" {
		t.Fatal(full)
	}
	mu.Unlock()

	restored := newDesktopUpdater(1, dir, t.TempDir(), "windows-amd64")
	defer restored.close()
	restored.client.Transport = updateTransport(func(r *http.Request) (*http.Response, error) {
		if r.Header.Get("Range") != "" {
			t.Error("remembered success must skip probes")
		}
		if bytes.Contains([]byte(r.URL.String()), []byte("desktop-update-v2.json")) {
			if r.URL.Host != "gh-proxy.org" {
				t.Errorf("wrong manifest route %s", r.URL.Host)
			}
			return response(r, 200, manifest), nil
		}
		if r.URL.Host != "v4.gh-proxy.org" {
			t.Errorf("wrong ZIP route %s", r.URL.Host)
		}
		return response(r, 200, zip), nil
	})
	restored.check()
	waitUpdater(t, restored)
	restored.download()
	waitUpdater(t, restored)
	if restored.snapshot().State != "ready" {
		t.Fatal(restored.snapshot())
	}
}

func TestDesktopProbeFailureSkipsHardFailureAndRetriesUnsupportedRange(t *testing.T) {
	m, data := updateFixture(t, "windows-amd64")
	u := newDesktopUpdater(1, t.TempDir(), t.TempDir(), "windows-amd64")
	defer u.close()
	u.target = &m
	var mu sync.Mutex
	var requests []string
	u.client.Transport = updateTransport(func(r *http.Request) (*http.Response, error) {
		isProbe := r.Header.Get("Range") != ""
		kind := "full"
		if isProbe {
			kind = "probe"
		}
		mu.Lock()
		requests = append(requests, kind+":"+r.URL.Host)
		mu.Unlock()
		// HTTP 200 without actual data must not succeed. An unsupported
		// Range still receives one regular GET after other bounded probes.
		if r.URL.Host == "gh-proxy.com" && isProbe {
			return response(r, 200, nil), nil
		}
		if r.URL.Host == "v4.gh-proxy.org" {
			if isProbe {
				return response(r, 416, nil), nil
			}
			return response(r, 200, data), nil
		}
		return response(r, 502, nil), nil
	})
	u.download()
	waitUpdater(t, u)
	if u.snapshot().State != "ready" {
		t.Fatal(u.snapshot())
	}
	mu.Lock()
	defer mu.Unlock()
	if len(requests) != 5 || requests[4] != "full:v4.gh-proxy.org" {
		t.Fatal(requests)
	}
	for _, r := range requests {
		if r == "full:gh-proxy.com" || r == "full:github.com" {
			t.Fatal(requests)
		}
	}
}

type blockingUpdateBody struct {
	ctx    context.Context
	first  []byte
	closed atomic.Bool
}

func (b *blockingUpdateBody) Read(p []byte) (int, error) {
	if len(b.first) > 0 {
		n := copy(p, b.first)
		b.first = b.first[n:]
		return n, nil
	}
	<-b.ctx.Done()
	return 0, b.ctx.Err()
}
func (b *blockingUpdateBody) Close() error { b.closed.Store(true); return nil }

func TestDesktopRememberedBodyTimeoutAndLowSpeedFallback(t *testing.T) {
	for _, tc := range []struct {
		name  string
		first []byte
	}{
		{"headers-but-no-byte", nil}, {"one-byte-then-stall", []byte{'P'}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m, zip := updateFixture(t, "windows-amd64")
			u := newDesktopUpdater(1, t.TempDir(), t.TempDir(), "windows-amd64")
			defer u.close()
			u.target = &m
			// Keep deterministic tests short; the production defaults are
			// separately defined and not altered by these fixtures.
			u.routeTiming = desktopRouteTiming{100 * time.Millisecond, 100 * time.Millisecond, 16 * 1024, 3 * time.Second, 3 * time.Second}
			u.rememberRoute(false, desktopProxy)
			var mu sync.Mutex
			var requests []string
			var blocked *blockingUpdateBody
			u.client.Transport = updateTransport(func(r *http.Request) (*http.Response, error) {
				mu.Lock()
				requests = append(requests, r.URL.Host)
				mu.Unlock()
				if r.URL.Host == "gh-proxy.com" {
					b := &blockingUpdateBody{ctx: r.Context(), first: append([]byte(nil), tc.first...)}
					blocked = b
					resp := response(r, 200, zip)
					resp.Body = b
					return resp, nil
				}
				if r.URL.Host == "github.com" {
					return response(r, 200, zip), nil
				}
				return response(r, 503, nil), nil
			})
			u.download()
			waitUpdater(t, u)
			if u.snapshot().State != "ready" || blocked == nil || !blocked.closed.Load() {
				t.Fatal(u.snapshot(), blocked)
			}
			mu.Lock()
			defer mu.Unlock()
			if len(requests) != len(desktopProxies)+1 || requests[0] != "gh-proxy.com" || requests[len(requests)-1] != "github.com" {
				t.Fatal(requests)
			}
			if u.rememberedRoute(false) != desktopDirectRoute {
				t.Fatal("direct success not remembered")
			}
		})
	}
}

type countedProbeBody struct{ count, closed *atomic.Int64 }

func (b *countedProbeBody) Read(p []byte) (int, error) {
	offset := b.count.Load()
	for i := range p {
		p[i] = 'x'
	}
	if offset == 0 {
		copy(p, []byte("PK\x03\x04"))
	}
	b.count.Add(int64(len(p)))
	return len(p), nil
}
func (b *countedProbeBody) Close() error { b.closed.Add(1); return nil }
func TestDesktopProbeReadsOnlyBoundedPrefixAndJoinsPeers(t *testing.T) {
	u := newDesktopUpdater(1, t.TempDir(), t.TempDir(), "windows-amd64")
	defer u.close()
	var c [2]atomic.Int64
	var closed, started atomic.Int64
	gate := make(chan struct{})
	u.client.Transport = updateTransport(func(r *http.Request) (*http.Response, error) {
		if r.Header.Get("Range") != "bytes=0-32767" {
			t.Error("missing bounded range")
		}
		idx := 0
		if r.URL.Host == "v4.gh-proxy.org" {
			idx = 1
		}
		if started.Add(1) == 2 {
			close(gate)
		}
		<-gate
		resp := response(r, 200, nil)
		resp.Body = &countedProbeBody{count: &c[idx], closed: &closed}
		resp.ContentLength = 100 * 1024 * 1024 // proxy ignores Range; must still stop at 32 KiB
		return resp, nil
	})
	chosen, _ := u.preferredProbe(u.ctx, desktopProxies[:2], desktopPublicBase+"test.zip")
	if chosen == "" || started.Load() != 2 || closed.Load() != 2 || c[0].Load() > desktopProbeBytes || c[1].Load() > desktopProbeBytes {
		t.Fatal(chosen, started.Load(), closed.Load(), c[0].Load(), c[1].Load())
	}
}

// A body-close barrier ensures the invalid catalog has actually been read
// before the good candidate answers. Selecting on a JSON prefix would cancel
// the valid peer; selecting only after validation keeps it alive.
type signalManifestBody struct {
	io.ReadCloser
	closed chan struct{}
	once   sync.Once
}

func (b *signalManifestBody) Close() error {
	b.once.Do(func() { close(b.closed) })
	return b.ReadCloser.Close()
}

func TestDesktopManifestRaceRejectsStaleOrMalformedBeforeWinner(t *testing.T) {
	m, _ := updateFixture(t, "windows-amd64")
	newest := m
	newest.Code = m.Code + 1
	valid, _ := json.Marshal(newest)
	stale := m
	stale.Code = m.Code - 1
	staleBytes, _ := json.Marshal(stale)
	for name, bad := range map[string][]byte{"stale": staleBytes, "malformed": []byte("{\"schema\":1"), "invalid": []byte("{\"schema\":99}")} {
		t.Run(name, func(t *testing.T) {
			u := newDesktopUpdater(1, t.TempDir(), t.TempDir(), "windows-amd64")
			defer u.close()
			u.target = &m // known newer catalog must not regress
			signal := make(chan struct{})
			var calls atomic.Int64
			u.client.Transport = updateTransport(func(r *http.Request) (*http.Response, error) {
				calls.Add(1)
				if r.Header.Get("Range") != "" {
					t.Error("metadata should be checked with a single complete GET")
				}
				switch r.URL.Host {
				case "gh-proxy.com":
					resp := response(r, 200, bad)
					resp.Body = &signalManifestBody{ReadCloser: resp.Body, closed: signal}
					return resp, nil
				case "v4.gh-proxy.org":
					select {
					case <-signal:
					case <-r.Context().Done():
						return nil, r.Context().Err()
					}
					return response(r, 200, valid), nil
				default:
					t.Errorf("unnecessary route %s", r.URL.Host)
					return response(r, 503, nil), nil
				}
			})
			u.check()
			waitUpdater(t, u)
			if status := u.snapshot(); status.LatestCode != newest.Code || calls.Load() != 2 || u.rememberedRoute(true) != "https://v4.gh-proxy.org/" {
				t.Fatal(status, calls.Load(), u.rememberedRoute(true))
			}
		})
	}
}

func TestDesktopRouteHistoryExpiresIndependentlyAndRefreshes(t *testing.T) {
	m, _ := updateFixture(t, "windows-amd64")
	manifest, _ := json.Marshal(m)
	dir := t.TempDir()
	u := newDesktopUpdater(1, dir, t.TempDir(), "windows-amd64")
	defer u.close()
	now := time.Now()
	history := desktopRouteHistory{Manifest: "https://gh-proxy.org/", ManifestAt: now.Add(-25 * time.Hour).UnixMilli(), Package: "https://v4.gh-proxy.org/", PackageAt: now.Add(-time.Hour).UnixMilli()}
	data, _ := json.Marshal(history)
	if err := os.WriteFile(u.stateFile+".routes", data, 0600); err != nil {
		t.Fatal(err)
	}
	if u.rememberedRoute(true) != "" || u.rememberedRoute(false) != history.Package {
		t.Fatal("independent expiration failed")
	}
	var calls atomic.Int64
	u.client.Transport = updateTransport(func(r *http.Request) (*http.Response, error) {
		calls.Add(1)
		if r.URL.Host != "gh-proxy.com" && r.URL.Host != "v4.gh-proxy.org" {
			t.Errorf("expired route was prioritized: %s", r.URL.Host)
		}
		return response(r, 200, manifest), nil
	})
	u.check()
	waitUpdater(t, u)
	if calls.Load() < 1 || calls.Load() > 2 || !u.snapshot().UpdateAvailable || u.rememberedRoute(true) == history.Manifest {
		t.Fatal(calls.Load(), u.snapshot(), u.rememberedRoute(true))
	}
	u.mu.Lock()
	previous := time.Now().Add(-23 * time.Hour).UnixMilli()
	route := u.routeHistory.Manifest
	u.routeHistory.ManifestAt = previous
	u.mu.Unlock()
	if u.rememberedRoute(true) != route {
		t.Fatal("fresh route ignored")
	}
	u.rememberRoute(true, route)
	restored := newDesktopUpdater(1, dir, t.TempDir(), "windows-amd64")
	defer restored.close()
	if restored.rememberedRoute(true) != route || restored.rememberedRoute(false) != history.Package {
		t.Fatal("refreshed routes not persisted")
	}
	restored.mu.Lock()
	at := restored.routeHistory.ManifestAt
	packageAt := restored.routeHistory.PackageAt
	restored.mu.Unlock()
	if at <= previous || packageAt != history.PackageAt {
		t.Fatal(at, previous, packageAt, history.PackageAt)
	}
}
