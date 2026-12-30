package main

import (
	"bufio"
	"context"
	"crypto/subtle"
	"io"
	"net"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

// The only way to establish ownership is the Android parent's private process
// stdin. HTTP headers are proofs of an existing owner, never activation.
// No window size or playback delivery behavior is changed in this candidate.
const nativeRangeOwnerHeader = "X-Hongguo-Native-Range-Owner"
const nativeRangeOwnerLifetime = 5 * time.Minute

var rangeOwnerToken = regexp.MustCompile("^[a-f0-9]{24}$")
var rangeOwnerProof = regexp.MustCompile("^[a-f0-9]{32}$")
var nativeRangeOwners rangeOwnerRegistry

type rangeOwnerRegistry struct {
	mu           sync.Mutex
	generation   uint64
	token, proof string
	ownerCtx     context.Context
	cancel       context.CancelFunc
	readers      map[string]int
	lifetime     time.Duration
}

func (o *rangeOwnerRegistry) apply(generation uint64, token, proof string) bool {
	if generation == 0 || (token != "" || proof != "") && (!rangeOwnerToken.MatchString(token) || !rangeOwnerProof.MatchString(proof)) {
		return false
	}
	o.mu.Lock()
	defer o.mu.Unlock()
	if generation <= o.generation {
		return false
	}
	o.revokeLocked()
	o.generation = generation
	o.token, o.proof = token, proof
	if token != "" {
		lifetime := o.lifetime
		if lifetime <= 0 || lifetime > nativeRangeOwnerLifetime {
			lifetime = nativeRangeOwnerLifetime
		}
		o.ownerCtx, o.cancel = context.WithTimeout(context.Background(), lifetime)
	}
	return true
}

func (o *rangeOwnerRegistry) revokeLocked() {
	if o.cancel != nil {
		o.cancel()
	}
	o.token, o.proof, o.ownerCtx, o.cancel = "", "", nil, nil
}

// An EOF, malformed protocol, or broken parent pipe fails closed. Only the
// Android child is explicitly started with this reader; desktops never read stdin.
func (o *rangeOwnerRegistry) readControlPipe(r io.Reader) {
	defer func() {
		o.mu.Lock()
		o.revokeLocked()
		o.mu.Unlock()
	}()
	scanner := bufio.NewScanner(r)
	scanner.Buffer(make([]byte, 128), 256)
	for scanner.Scan() {
		f := strings.Split(scanner.Text(), " ")
		if len(f) != 4 || f[0] != "RANGE_OWNER_V1" {
			return
		}
		generation, err := strconv.ParseUint(f[1], 10, 64)
		if err != nil {
			return
		}
		if f[2] == "-" && f[3] == "-" {
			f[2], f[3] = "", ""
		} else if !rangeOwnerToken.MatchString(f[2]) || !rangeOwnerProof.MatchString(f[3]) {
			return
		}
		if !o.apply(generation, f[2], f[3]) {
			return
		}
	}
}

type nativeRangeGrant struct {
	registry   *rangeOwnerRegistry
	token      string
	generation uint64
	ctx        context.Context
	closed     bool
}

// Every concurrent GET of this media token counts, including non-native and
// unqualified requests. An overlap permanently cancels that owner's grant.
// HEAD does not consume the body and never qualifies.
func (o *rangeOwnerRegistry) begin(r *http.Request, token string) (*nativeRangeGrant, func()) {
	if r.Method != http.MethodGet {
		return nil, func() {}
	}
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.readers == nil {
		o.readers = make(map[string]int)
	}
	o.readers[token]++
	if o.readers[token] > 1 && o.token == token {
		o.revokeLocked()
	}
	var grant *nativeRangeGrant
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	remote := net.ParseIP(host)
	proof := r.Header.Values(nativeRangeOwnerHeader)
	local, _ := r.Context().Value(http.LocalAddrContextKey).(net.Addr)
	if err == nil && remote != nil && remote.IsLoopback() && local != nil && r.Host == local.String() &&
		r.URL.EscapedPath() == "/minireel-proxy/media/"+token+".mp4" && r.URL.RawQuery == "" && !r.URL.ForceQuery && r.URL.Fragment == "" &&
		len(proof) == 1 && subtle.ConstantTimeCompare([]byte(proof[0]), []byte(o.proof)) == 1 && token == o.token &&
		o.ownerCtx != nil && o.ownerCtx.Err() == nil && o.readers[token] == 1 {
		grant = &nativeRangeGrant{registry: o, token: token, generation: o.generation, ctx: o.ownerCtx}
	}
	return grant, func() {
		o.mu.Lock()
		defer o.mu.Unlock()
		if grant != nil {
			grant.closed = true
		}
		o.readers[token]--
		if o.readers[token] == 0 {
			delete(o.readers, token)
		}
	}
}

func (g *nativeRangeGrant) eligible() bool {
	if g == nil || g.ctx.Err() != nil {
		return false
	}
	g.registry.mu.Lock()
	defer g.registry.mu.Unlock()
	return !g.closed && g.ctx.Err() == nil && g.registry.generation == g.generation && g.registry.token == g.token && g.registry.readers[g.token] == 1
}

type nativeRangeGrantContextKey struct{}

func withNativeRangeOwner(r *http.Request, token string) (*http.Request, func()) {
	return nativeRangeOwners.wrap(r, token)
}

func (o *rangeOwnerRegistry) wrap(r *http.Request, token string) (*http.Request, func()) {
	grant, done := o.begin(r, token)
	// This header never leaves the local request, even if future upstream
	// request code is refactored. Current upstream requests build a fresh map.
	r.Header.Del(nativeRangeOwnerHeader)
	return r.WithContext(context.WithValue(r.Context(), nativeRangeGrantContextKey{}, grant)), done
}
