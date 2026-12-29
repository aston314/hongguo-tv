package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const desktopProbeBytes = 32 * 1024
const desktopDirectRoute = "direct"
const desktopRouteTTL = 24 * time.Hour

// Keep the successful route per resource kind. A direct-route success is
// recorded as such, but cannot promote GitHub ahead of the configured proxies.
type desktopRouteHistory struct {
	Manifest   string `json:"manifest"`
	ManifestAt int64  `json:"manifest_at"`
	Package    string `json:"package"`
	PackageAt  int64  `json:"package_at"`
}

type desktopRouteTiming struct {
	firstByte      time.Duration
	slowWindow     time.Duration
	bytesPerSecond int64
	manifestLimit  time.Duration
	packageLimit   time.Duration
}

func defaultDesktopRouteTiming() desktopRouteTiming {
	return desktopRouteTiming{5 * time.Second, 10 * time.Second, 16 * 1024, 10 * time.Second, 7 * time.Minute}
}

func desktopUpdateRoutes() []string {
	var routes []string
	seen := map[string]bool{}
	for _, route := range desktopProxies {
		p, err := url.Parse(route)
		if err != nil || p.Scheme != "https" || p.Host == "" || p.User != nil || p.RawQuery != "" || p.Fragment != "" || !strings.HasSuffix(route, "/") || seen[route] {
			continue
		}
		seen[route] = true
		routes = append(routes, route)
	}
	return routes
}

func (u *desktopUpdater) loadRouteHistory() {
	u.routeOnce.Do(func() {
		var history desktopRouteHistory
		if b, err := readUpdateCache(u.stateFile+".routes", 4096); err == nil {
			_ = json.Unmarshal(b, &history)
		}
		u.mu.Lock()
		u.routeHistory = history
		u.mu.Unlock()
	})
}

func (u *desktopUpdater) rememberedRoute(manifest bool) string {
	u.loadRouteHistory()
	u.mu.Lock()
	defer u.mu.Unlock()
	route, recorded := u.routeHistory.Package, u.routeHistory.PackageAt
	if manifest {
		route, recorded = u.routeHistory.Manifest, u.routeHistory.ManifestAt
	}
	now := time.Now().UnixMilli()
	if recorded <= 0 || recorded > now || now-recorded >= desktopRouteTTL.Milliseconds() {
		return ""
	}
	return route
}

func (u *desktopUpdater) rememberRoute(manifest bool, route string) {
	u.loadRouteHistory()
	u.mu.Lock()
	defer u.mu.Unlock()
	var recorded int64
	if route != "" {
		recorded = time.Now().UnixMilli()
	}
	// Refresh the timestamp even if the validated winning route is unchanged.
	if manifest {
		u.routeHistory.Manifest, u.routeHistory.ManifestAt = route, recorded
	} else {
		u.routeHistory.Package, u.routeHistory.PackageAt = route, recorded
	}
	data, err := json.Marshal(u.routeHistory)
	if err != nil {
		return
	}
	// An unavailable cache must never make the updater fail. Write atomically
	// so an interruption cannot leave an invalid route record on disk.
	dir := filepath.Dir(u.stateFile)
	if err = os.MkdirAll(dir, 0700); err != nil {
		return
	}
	f, err := os.CreateTemp(dir, ".hongguo-update-routes-*")
	if err != nil {
		return
	}
	defer os.Remove(f.Name())
	_, err = f.Write(data)
	closeErr := f.Close()
	if err == nil && closeErr == nil {
		_ = os.Rename(f.Name(), u.stateFile+".routes")
	}
}

func desktopRouteAddress(route, origin string) string {
	if route == desktopDirectRoute {
		return origin
	}
	return route + origin
}

func (u *desktopUpdater) updateRequest(ctx context.Context, route, origin string, probe bool) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, "GET", desktopRouteAddress(route, origin), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "HongguoDesktop/"+desktopVersion)
	req.Header.Set("Accept-Encoding", "identity")
	req.Header.Set("Cache-Control", "no-cache")
	if probe {
		req.Header.Set("Range", "bytes=0-32767")
	}
	return u.client.Do(req)
}

type desktopProbeState int

const (
	probeFailed    desktopProbeState = iota // actual bounded GET failed; move on for this operation
	probeCandidate                          // actual prefix read successfully
	probeTryFull                            // unsupported Range or cancelled by an earlier successful peer
)

// Probe a bounded prefix, not HEAD. A proxy may ignore Range and return HTTP
// 200; the body is still closed after at most 32 KiB. HTTP status alone is
// insufficient. This is only a hint for ordering, never full validation.
func (u *desktopUpdater) probeRoute(ctx context.Context, route, origin string) desktopProbeState {
	probe, cancel := context.WithTimeout(ctx, u.routeTiming.firstByte)
	defer cancel()
	state := probeFailed
	resp, err := u.updateRequest(probe, route, origin, true)
	if err != nil {
		if ctx.Err() != nil {
			return probeTryFull
		}
		return state
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusRequestedRangeNotSatisfiable || resp.StatusCode == http.StatusBadRequest || resp.StatusCode == http.StatusMethodNotAllowed || resp.StatusCode == http.StatusNotImplemented {
		return probeTryFull // Range is not uniformly supported by public mirrors.
	}
	if resp.StatusCode != http.StatusOK && (resp.StatusCode != http.StatusPartialContent || !strings.HasPrefix(resp.Header.Get("Content-Range"), "bytes 0-")) {
		if ctx.Err() != nil {
			return probeTryFull
		}
		return state
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, desktopProbeBytes))
	if err != nil || probe.Err() != nil {
		if ctx.Err() != nil {
			return probeTryFull
		}
		return state
	}
	if bytes.HasPrefix(data, []byte("PK\x03\x04")) {
		return probeCandidate
	}
	return state
}

// No probe goroutine survives the batch. At most two probes are active;
// cancel the other as soon as one actual prefix succeeds, and join both
// before making a full request. A timeout/error/no-body is a failed attempt
// for this operation; Range unsupported or a peer cancellation permits one
// deferred regular GET. No failure permanently excludes a configured route.
func (u *desktopUpdater) preferredProbe(ctx context.Context, routes []string, origin string) (string, []string) {
	group, cancel := context.WithCancel(ctx)
	defer cancel()
	type result struct {
		route string
		state desktopProbeState
	}
	results := make(chan result, len(routes))
	for _, route := range routes {
		go func(route string) { results <- result{route, u.probeRoute(group, route, origin)} }(route)
	}
	winner := ""
	var fallback []string
	for range routes {
		r := <-results
		if r.state == probeCandidate && winner == "" {
			winner = r.route
			cancel()
		} else if r.state != probeFailed {
			fallback = append(fallback, r.route)
		}
	}
	if ctx.Err() != nil {
		return "", nil
	}
	return winner, fallback
}

// Measure actual bytes consumed from the HTTP stream. A first-byte timer
// includes connection, redirect, headers and the initial body read. Once
// bytes arrive, the rolling interval watchdog abandons prolonged negligible
// throughput (including a completely stalled body), not normal brief pauses.
type desktopWatchedBody struct {
	io.ReadCloser
	firstTimer            *time.Timer
	count                 atomic.Int64
	first, finished       chan struct{}
	firstOnce, finishOnce sync.Once
}

func (b *desktopWatchedBody) Read(p []byte) (int, error) {
	n, err := b.ReadCloser.Read(p)
	if n > 0 {
		b.count.Add(int64(n))
		b.firstOnce.Do(func() { b.firstTimer.Stop(); close(b.first) })
	}
	if err != nil {
		b.finishOnce.Do(func() { close(b.finished) })
	}
	return n, err
}

func (b *desktopWatchedBody) Close() error {
	b.finishOnce.Do(func() { close(b.finished) })
	return b.ReadCloser.Close()
}

func (b *desktopWatchedBody) watch(ctx context.Context, cancel context.CancelFunc, timing desktopRouteTiming) {
	select {
	case <-ctx.Done():
		return
	case <-b.finished:
		return
	case <-b.first:
	}
	ticker := time.NewTicker(timing.slowWindow)
	defer ticker.Stop()
	var prev int64
	minimum := int64(timing.slowWindow) * timing.bytesPerSecond / int64(time.Second)
	for {
		select {
		case <-ctx.Done():
			return
		case <-b.finished:
			return
		case <-ticker.C:
			current := b.count.Load()
			if current-prev < minimum {
				// Avoid declaring a slow transfer if the stream ended as the
				// timer fired. Verification may still be reading disk.
				select {
				case <-b.finished:
					return
				default:
				}
				cancel()
				return
			}
			prev = current
		}
	}
}

func (u *desktopUpdater) tryRoute(ctx context.Context, route, origin string, manifest bool, read func(*http.Response) error) error {
	limit := u.routeTiming.packageLimit
	if manifest {
		limit = u.routeTiming.manifestLimit
	}
	attempt, cancel := context.WithTimeout(ctx, limit)
	defer cancel()
	firstTimer := time.AfterFunc(u.routeTiming.firstByte, cancel)
	defer firstTimer.Stop()
	resp, err := u.updateRequest(attempt, route, origin, false)
	if err != nil {
		return err
	}
	if resp.StatusCode != http.StatusOK {
		resp.Body.Close()
		return fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	body := &desktopWatchedBody{ReadCloser: resp.Body, firstTimer: firstTimer, first: make(chan struct{}), finished: make(chan struct{})}
	resp.Body = body
	joined := make(chan struct{})
	go func() { defer close(joined); body.watch(attempt, cancel, u.routeTiming) }()
	err = read(resp)
	body.Close()
	<-joined
	if err == nil && attempt.Err() != nil {
		err = attempt.Err()
	}
	return err
}

func (u *desktopUpdater) updateRouteMessage(manifest, retry, probing bool) {
	u.mu.Lock()
	defer u.mu.Unlock()
	if probing {
		u.status.Message = "正在探测可用更新线路…"
	} else if retry {
		u.status.Message = "当前线路失败，正在尝试下一条更新线路…"
	} else if manifest {
		u.status.Message = "正在检查新版本…"
	} else {
		u.status.Message = "正在连接下载服务…"
	}
	if !manifest {
		u.status.Downloaded = 0
	}
}

func (u *desktopUpdater) withZIPResponse(ctx context.Context, origin string, read func(*http.Response) error) error {
	const manifest = false
	routes := desktopUpdateRoutes()
	remembered := u.rememberedRoute(manifest)
	last := errors.New("no eligible update route")
	attempted := false
	try := func(route string) bool {
		if ctx.Err() != nil {
			return false
		}
		u.updateRouteMessage(manifest, attempted, false)
		attempted = true
		last = u.tryRoute(ctx, route, origin, manifest, read)
		if last == nil && ctx.Err() == nil {
			// The callback has checked the complete ZIP, so only
			// now may this route become the remembered winner.
			u.rememberRoute(manifest, route)
			return true
		}
		return false
	}
	// A remembered eligible proxy skips probing. A direct success may have
	// been recorded but direct is never promoted ahead of proxies.
	for i, route := range routes {
		if route != remembered {
			continue
		}
		if try(route) {
			return nil
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		u.rememberRoute(manifest, "")
		routes = append(routes[:i], routes[i+1:]...)
		break
	}
	var deferred []string
	for i := 0; i < len(routes); i += 2 {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		end := i + 2
		if end > len(routes) {
			end = len(routes)
		}
		pair := routes[i:end]
		u.updateRouteMessage(manifest, attempted, true)
		winner, fallback := u.preferredProbe(ctx, pair, origin)
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if winner != "" && try(winner) {
			return nil
		}
		deferred = append(deferred, fallback...)
		attempted = true
	}
	// A cancelled sibling or unsupported Range may handle a normal GET better.
	// Give these remaining proxies one full bounded attempt, not a second
	// timeout for hard-failed probes.
	for _, route := range deferred {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if try(route) {
			return nil
		}
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if try(desktopDirectRoute) {
		return nil
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	return last
}

// Metadata is small and already bounded. Race complete, independent validated
// catalogs instead of probing a prefix and requesting the same manifest twice.
// A malformed, stale or incomplete catalog can never cancel another candidate.
func (u *desktopUpdater) fetchManifestRoute(ctx context.Context, route string, minExpectedCode int) (desktopManifest, error) {
	var candidate desktopManifest
	err := u.tryRoute(ctx, route, desktopManifestURL, true, func(resp *http.Response) error {
		b, err := io.ReadAll(io.LimitReader(resp.Body, 1024*1024+1))
		if err != nil {
			return err
		}
		if len(b) > 1024*1024 {
			return errors.New("manifest too large")
		}
		if err = json.Unmarshal(b, &candidate); err != nil {
			return err
		}
		if err = validateDesktopManifest(candidate); err != nil {
			return err
		}
		if candidate.Code < minExpectedCode {
			return errors.New("stale update catalog")
		}
		return nil
	})
	if err != nil {
		return desktopManifest{}, err
	}
	return candidate, nil
}

func (u *desktopUpdater) fetchManifest(ctx context.Context, minExpectedCode int) (desktopManifest, error) {
	routes := desktopUpdateRoutes()
	remembered := u.rememberedRoute(true)
	attempted := false
	var last error
	for i, route := range routes {
		if route != remembered {
			continue
		}
		if ctx.Err() != nil {
			return desktopManifest{}, ctx.Err()
		}
		u.updateRouteMessage(true, false, false)
		candidate, err := u.fetchManifestRoute(ctx, route, minExpectedCode)
		if ctx.Err() != nil {
			return desktopManifest{}, ctx.Err()
		}
		if err == nil {
			u.rememberRoute(true, route)
			return candidate, nil
		}
		last = err
		attempted = true
		u.rememberRoute(true, "")
		routes = append(routes[:i], routes[i+1:]...)
		break
	}
	for i := 0; i < len(routes); i += 2 {
		if ctx.Err() != nil {
			return desktopManifest{}, ctx.Err()
		}
		end := i + 2
		if end > len(routes) {
			end = len(routes)
		}
		pair := routes[i:end]
		u.updateRouteMessage(true, attempted, false)
		attempted = true
		group, cancel := context.WithCancel(ctx)
		type result struct {
			route    string
			manifest desktopManifest
			err      error
		}
		results := make(chan result, len(pair))
		for _, route := range pair {
			go func(route string) {
				candidate, err := u.fetchManifestRoute(group, route, minExpectedCode)
				results <- result{route, candidate, err}
			}(route)
		}
		var winner *result
		for range pair {
			r := <-results
			if r.err == nil && winner == nil {
				winner = &r
				cancel()
			} else if r.err != nil {
				last = r.err
			}
		}
		cancel()
		if ctx.Err() != nil {
			return desktopManifest{}, ctx.Err()
		}
		if winner != nil {
			u.rememberRoute(true, winner.route)
			return winner.manifest, nil
		}
	}
	// Every eligible configured proxy has had one complete bounded attempt.
	// Direct remains last regardless of previous direct success.
	if ctx.Err() != nil {
		return desktopManifest{}, ctx.Err()
	}
	u.updateRouteMessage(true, attempted, false)
	candidate, err := u.fetchManifestRoute(ctx, desktopDirectRoute, minExpectedCode)
	if ctx.Err() != nil {
		return desktopManifest{}, ctx.Err()
	}
	if err == nil {
		u.rememberRoute(true, desktopDirectRoute)
		return candidate, nil
	}
	if err != nil {
		last = err
	}
	return desktopManifest{}, last
}
