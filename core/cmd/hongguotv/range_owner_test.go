package main

import (
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

const ownerTestToken = "0123456789abcdef01234567"
const ownerTestProof = "0123456789abcdef0123456789abcdef"
const ownerTestProof2 = "0123456789abcdef0123456789abcde0"

func ownerRequest(method, token, proof string) *http.Request {
	r := httptest.NewRequest(method, "http://127.0.0.1:1234/minireel-proxy/media/"+token+".mp4", nil)
	r.RemoteAddr = "127.0.0.1:54321"
	r = r.WithContext(context.WithValue(r.Context(), http.LocalAddrContextKey, &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 1234}))
	if proof != "" {
		r.Header.Set(nativeRangeOwnerHeader, proof)
	}
	return r
}

func TestNativeRangeOwnerRequiresPrivatePipeProof(t *testing.T) {
	var registry rangeOwnerRegistry
	request := ownerRequest(http.MethodGet, ownerTestToken, ownerTestProof)
	grant, end := registry.begin(request, ownerTestToken)
	if grant.eligible() {
		t.Fatal("HTTP marker cannot establish ownership")
	}
	end()
	if !registry.apply(1, ownerTestToken, ownerTestProof) {
		t.Fatal("owner registration failed")
	}
	for _, tc := range []struct {
		name, method, token, proof string
		modify                     func(*http.Request)
	}{
		{"wrong-proof", http.MethodGet, ownerTestToken, ownerTestProof2, nil},
		{"wrong-token", http.MethodGet, "ffffffffffffffffffffffff", ownerTestProof, nil},
		{"head", http.MethodHead, ownerTestToken, ownerTestProof, nil},
		{"external", http.MethodGet, ownerTestToken, ownerTestProof, func(r *http.Request) { r.RemoteAddr = "192.0.2.1:1234" }},
		{"other-host", http.MethodGet, ownerTestToken, ownerTestProof, func(r *http.Request) { r.Host = "127.0.0.1:9876" }},
		{"query", http.MethodGet, ownerTestToken, ownerTestProof, func(r *http.Request) { r.URL.RawQuery = "lease=x" }},
		{"duplicate-header", http.MethodGet, ownerTestToken, ownerTestProof, func(r *http.Request) { r.Header.Add(nativeRangeOwnerHeader, ownerTestProof) }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := ownerRequest(tc.method, tc.token, tc.proof)
			if tc.modify != nil {
				tc.modify(r)
			}
			g, done := registry.begin(r, tc.token)
			defer done()
			if g.eligible() {
				t.Fatal("invalid request qualified")
			}
		})
	}
	g, done := registry.begin(request, ownerTestToken)
	if !g.eligible() {
		t.Fatal("current local owner did not qualify")
	}
	done()
	if g.eligible() {
		t.Fatal("released request retained ownership")
	}
}

func TestNativeRangeOwnerOverlapAndSupersession(t *testing.T) {
	var registry rangeOwnerRegistry
	registry.apply(1, ownerTestToken, ownerTestProof)
	g, done := registry.begin(ownerRequest(http.MethodGet, ownerTestToken, ownerTestProof), ownerTestToken)
	if !g.eligible() {
		t.Fatal("owner not eligible")
	}
	// Non-native overlap cancels the grant, even if that request closes.
	_, finish := registry.begin(ownerRequest(http.MethodGet, ownerTestToken, ""), ownerTestToken)
	finish()
	if g.eligible() || g.ctx.Err() == nil {
		t.Fatal("overlap did not cancel")
	}
	done()
	registry.apply(2, ownerTestToken, ownerTestProof2)
	newGrant, newDone := registry.begin(ownerRequest(http.MethodGet, ownerTestToken, ownerTestProof2), ownerTestToken)
	defer newDone()
	if !newGrant.eligible() || g.eligible() {
		t.Fatal("supersession failed")
	}
	if registry.apply(1, ownerTestToken, ownerTestProof) {
		t.Fatal("stale generation accepted")
	}
	registry.apply(3, "", "")
	if newGrant.eligible() || newGrant.ctx.Err() == nil {
		t.Fatal("revocation did not cancel")
	}
}

func TestNativeRangeOwnerPipeEOFAndMalformed(t *testing.T) {
	for _, bad := range []string{"", "bad\n", "RANGE_OWNER_V1 1 - -\n", strings.Repeat("a", 300) + "\n"} {
		var registry rangeOwnerRegistry
		reader, writer := io.Pipe()
		closed := make(chan struct{})
		go func() { registry.readControlPipe(reader); reader.Close(); close(closed) }()
		if _, err := fmt.Fprintf(writer, "RANGE_OWNER_V1 1 %s %s\n", ownerTestToken, ownerTestProof); err != nil {
			t.Fatal(err)
		}
		deadline := time.Now().Add(time.Second)
		for {
			registry.mu.Lock()
			ready := registry.generation == 1
			registry.mu.Unlock()
			if ready {
				break
			}
			if time.Now().After(deadline) {
				t.Fatal("owner never registered")
			}
			time.Sleep(time.Millisecond)
		}
		g, done := registry.begin(ownerRequest(http.MethodGet, ownerTestToken, ownerTestProof), ownerTestToken)
		if !g.eligible() {
			t.Fatal("pipe owner not eligible")
		}
		if bad != "" {
			_, _ = io.WriteString(writer, bad)
		}
		writer.Close()
		select {
		case <-closed:
		case <-time.After(time.Second):
			t.Fatal("pipe did not close")
		}
		if g.eligible() || g.ctx.Err() == nil {
			t.Fatal("pipe failure retained owner")
		}
		done()
	}
}

func TestNativeRangeOwnerLocalHeaderRemovedBeforeHandler(t *testing.T) {
	var registry rangeOwnerRegistry
	registry.apply(1, ownerTestToken, ownerTestProof)
	r, done := registry.wrap(ownerRequest(http.MethodGet, ownerTestToken, ownerTestProof), ownerTestToken)
	defer done()
	if r.Header.Get(nativeRangeOwnerHeader) != "" {
		t.Fatal("private proof leaked beyond local boundary")
	}
	g, ok := r.Context().Value(nativeRangeGrantContextKey{}).(*nativeRangeGrant)
	if !ok || !g.eligible() {
		t.Fatal("ownership missing from request context")
	}
}

func TestNativeRangeOwnerExpiresWithoutNewForegroundLoad(t *testing.T) {
	registry := rangeOwnerRegistry{lifetime: 50 * time.Millisecond}
	registry.apply(1, ownerTestToken, ownerTestProof)
	g, done := registry.begin(ownerRequest(http.MethodGet, ownerTestToken, ownerTestProof), ownerTestToken)
	defer done()
	if !g.eligible() {
		t.Fatal("fresh owner did not qualify")
	}
	select {
	case <-g.ctx.Done():
	case <-time.After(time.Second):
		t.Fatal("lease did not expire")
	}
	if g.eligible() {
		t.Fatal("expired lease qualified")
	}
}
