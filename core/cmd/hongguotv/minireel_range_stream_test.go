package main

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"sync"
	"testing"
	"time"
)

const foregroundFixtureETag = `"fixture-identity"`

type foregroundFixtureRange struct{ start, end int64 }
type foregroundFixture struct {
	source         *miniReelRangeSource
	plain, encoded []byte
	guard          sync.Mutex
	ranges         []foregroundFixtureRange
	largeCount     int
}

func newForegroundFixture(t *testing.T, fault func(http.ResponseWriter, *http.Request, int64, int64, int) bool) *foregroundFixture {
	t.Helper()
	// Legal deterministic synthetic media bytes, with a single CENC sample
	// that deliberately crosses unaligned small/large chunk boundaries.
	const size = 8<<20 + 333
	f := &foregroundFixture{plain: make([]byte, size)}
	for i := range f.plain {
		f.plain[i] = byte(i*19 + i/251)
	}
	f.encoded = append([]byte(nil), f.plain...)
	key := bytes.Repeat([]byte{0x3a}, 16)
	iv := []byte{1, 4, 2, 8, 5, 7, 3, 9}
	const sampleStart = 333
	block, _ := aes.NewCipher(key)
	cipher.NewCTR(block, append(append([]byte(nil), iv...), make([]byte, 8)...)).XORKeyStream(f.encoded[sampleStart:], f.encoded[sampleStart:])
	prefix := []byte("clear synthetic prefix")
	copy(f.plain, prefix)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get(nativeRangeOwnerHeader) != "" {
			t.Error("native proof was forwarded upstream")
		}
		if r.Header.Get("If-Range") != foregroundFixtureETag {
			t.Errorf("missing strong validator: %q", r.Header.Get("If-Range"))
		}
		start, end, partial, err := parseMiniReelByteRange(r.Header.Get("Range"), int64(len(f.encoded)))
		if err != nil || !partial {
			t.Errorf("bad upstream Range: %s", r.Header.Get("Range"))
			w.WriteHeader(400)
			return
		}
		f.guard.Lock()
		f.ranges = append(f.ranges, foregroundFixtureRange{start, end})
		count := 0
		if end-start+1 > miniReelRangeChunkBytes {
			f.largeCount++
			count = f.largeCount
		}
		f.guard.Unlock()
		w.Header().Set("ETag", foregroundFixtureETag)
		w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", start, end, len(f.encoded)))
		w.Header().Set("Content-Length", strconv.FormatInt(end-start+1, 10))
		if fault != nil && count > 0 && fault(w, r, start, end, count) {
			return
		}
		w.WriteHeader(http.StatusPartialContent)
		_, _ = w.Write(f.encoded[start : end+1])
	}))
	t.Cleanup(server.Close)
	f.source = &miniReelRangeSource{URL: server.URL, ETag: foregroundFixtureETag, Length: int64(size), Prefix: prefix, Key: key, Samples: []mp4Sample{{Offset: sampleStart, Size: size - sampleStart, IV: iv}}}
	return f
}

func (f *foregroundFixture) snapshot() ([]foregroundFixtureRange, int) {
	f.guard.Lock()
	defer f.guard.Unlock()
	return append([]foregroundFixtureRange(nil), f.ranges...), f.largeCount
}

func (f *foregroundFixture) rangeRequest(t *testing.T, registry *rangeOwnerRegistry, rangeValue, proof string) (*http.Request, func()) {
	t.Helper()
	r := ownerRequest(http.MethodGet, ownerTestToken, proof)
	if rangeValue != "" {
		r.Header.Set("Range", rangeValue)
	}
	return registry.wrap(r, ownerTestToken)
}

type foregroundRecordingWriter struct {
	*httptest.ResponseRecorder
	writes []int
}

func (w *foregroundRecordingWriter) Write(p []byte) (int, error) {
	w.writes = append(w.writes, len(p))
	return w.ResponseRecorder.Write(p)
}

func TestNativeRangeOwnerStreamingContiguousAndBounded(t *testing.T) {
	var registry rangeOwnerRegistry
	registry.apply(1, ownerTestToken, ownerTestProof)
	f := newForegroundFixture(t, nil)
	r, done := f.rangeRequest(t, &registry, "bytes=0-", ownerTestProof)
	defer done()
	w := &foregroundRecordingWriter{ResponseRecorder: httptest.NewRecorder()}
	serveMiniReelRangeMedia(w, r, f.source)
	if w.Code != http.StatusPartialContent || !bytes.Equal(w.Body.Bytes(), f.plain) {
		t.Fatalf("response or transformed bytes differed: %d size=%d", w.Code, w.Body.Len())
	}
	requests, large := f.snapshot()
	if len(requests) != 3 || large != 2 || requests[0] != (foregroundFixtureRange{0, miniReelRangeChunkBytes - 1}) || requests[1].end-requests[1].start+1 != miniReelForegroundRangeBytes {
		t.Fatalf("unexpected upstream windows: %+v", requests)
	}
	if len(w.writes) < 2 || w.writes[0] != int(miniReelRangeChunkBytes) {
		t.Fatalf("first write not legacy size: %v", w.writes)
	}
	for _, n := range w.writes[1:] {
		if n > miniReelForegroundRangeScratch {
			t.Fatalf("stream write exceeded scratch: %d", n)
		}
	}
}

func TestNativeRangeOwnerStreamingFallbackKeepsExactPrefix(t *testing.T) {
	const consumed int64 = 700123 // not a chunk boundary; fail after partial read
	for _, mode := range []string{"truncated", "rejected", "auth-page", "clipped", "unknown-length"} {
		t.Run(mode, func(t *testing.T) {
			var registry rangeOwnerRegistry
			registry.apply(1, ownerTestToken, ownerTestProof)
			f := newForegroundFixture(t, func(w http.ResponseWriter, r *http.Request, start, end int64, count int) bool {
				switch mode {
				case "truncated":
					w.WriteHeader(http.StatusPartialContent)
					// A shorter body than Content-Length: net/http returns EOF.
					_, _ = w.Write(makeFixtureEncodedSlice(start, start+consumed))
				case "rejected":
					w.Header().Del("Content-Length")
					w.Header().Set("Content-Range", fmt.Sprintf("bytes */%d", 8<<20+333))
					w.WriteHeader(416)
				case "auth-page":
					w.Header().Del("Content-Length")
					w.Header().Set("ETag", `"error-page"`)
					w.WriteHeader(403)
				case "clipped":
					w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", start, start+100, 8<<20+333))
					w.Header().Set("Content-Length", "101")
					w.WriteHeader(206)
				case "unknown-length":
					w.Header().Del("Content-Length")
					w.Header().Set("Transfer-Encoding", "chunked")
					w.WriteHeader(206)
					w.(http.Flusher).Flush()
				}
				return true
			})
			r, done := f.rangeRequest(t, &registry, "bytes=0-", ownerTestProof)
			defer done()
			w := httptest.NewRecorder()
			serveMiniReelRangeMedia(w, r, f.source)
			if !bytes.Equal(w.Body.Bytes(), f.plain) {
				t.Fatalf("duplicate/missing or changed bytes (%d)", w.Body.Len())
			}
			requests, large := f.snapshot()
			if large != 1 || len(requests) < 3 {
				t.Fatalf("large window retried: %v", requests)
			}
			expected := miniReelRangeChunkBytes
			if mode == "truncated" {
				expected += consumed
			}
			if requests[2].start != expected {
				t.Fatalf("fallback start=%d want=%d", requests[2].start, expected)
			}
		})
	}
}

// Generate the same deterministic encrypted bytes for the truncated upstream
// response, without capturing or sharing the fixture while constructing it.
func makeFixtureEncodedSlice(start, end int64) []byte {
	const sampleStart int64 = 333
	b := make([]byte, end-start)
	for i := range b {
		x := int(start) + i
		b[i] = byte(x*19 + x/251)
	}
	block, _ := aes.NewCipher(bytes.Repeat([]byte{0x3a}, 16))
	_ = decryptMiniReelCTRFragment(b, []byte{1, 4, 2, 8, 5, 7, 3, 9}, block, start-sampleStart)
	return b
}

func TestNativeRangeOwnerStreamingIdentityChangesAreTerminal(t *testing.T) {
	for _, mode := range []string{"etag", "range", "length", "full-with-changed-etag"} {
		t.Run(mode, func(t *testing.T) {
			var registry rangeOwnerRegistry
			registry.apply(1, ownerTestToken, ownerTestProof)
			f := newForegroundFixture(t, func(w http.ResponseWriter, r *http.Request, start, end int64, count int) bool {
				switch mode {
				case "etag":
					w.Header().Set("ETag", `"wrong"`)
				case "range":
					w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", start+1, end, 8<<20+333))
				case "length":
					w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", start, end, 8<<20+334))
				case "full-with-changed-etag":
					w.Header().Set("ETag", `"wrong"`)
					w.WriteHeader(200)
					return true
				}
				w.WriteHeader(206)
				return true
			})
			r, done := f.rangeRequest(t, &registry, "bytes=0-", ownerTestProof)
			defer done()
			w := httptest.NewRecorder()
			serveMiniReelRangeMedia(w, r, f.source)
			requests, large := f.snapshot()
			if w.Body.Len() != int(miniReelRangeChunkBytes) || !bytes.Equal(w.Body.Bytes(), f.plain[:miniReelRangeChunkBytes]) || large != 1 || len(requests) != 2 {
				t.Fatalf("identity mismatch accepted or retried, len=%d requests=%v", w.Body.Len(), requests)
			}
		})
	}
}

func TestNativeRangeOwnerStreamingNonCurrentAndSeekStaySmall(t *testing.T) {
	for _, tc := range []struct {
		name, header, proof string
		start               int64
	}{
		{"ordinary", "bytes=0-", "", 0},
		{"seek", "bytes=123456-", ownerTestProof, 123456},
		{"suffix", "bytes=-99999999", ownerTestProof, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var registry rangeOwnerRegistry
			registry.apply(1, ownerTestToken, ownerTestProof)
			f := newForegroundFixture(t, nil)
			r, done := f.rangeRequest(t, &registry, tc.header, tc.proof)
			defer done()
			w := httptest.NewRecorder()
			serveMiniReelRangeMedia(w, r, f.source)
			if !bytes.Equal(w.Body.Bytes(), f.plain[tc.start:]) {
				t.Fatal("small path changed")
			}
			requests, large := f.snapshot()
			if large != 0 {
				t.Fatalf("large request used on %s: %v", tc.name, requests)
			}
		})
	}
}

func TestNativeRangeOwnerStreamingRevocationAndCancellation(t *testing.T) {
	for _, mode := range []string{"revoke", "overlap", "downstream-cancel"} {
		t.Run(mode, func(t *testing.T) {
			var registry rangeOwnerRegistry
			registry.apply(1, ownerTestToken, ownerTestProof)
			entered, upstreamCancelled := make(chan struct{}), make(chan struct{})
			f := newForegroundFixture(t, func(w http.ResponseWriter, r *http.Request, start, end int64, count int) bool {
				close(entered)
				select {
				case <-r.Context().Done():
					close(upstreamCancelled)
				case <-time.After(3 * time.Second):
					t.Error("large request was not canceled")
				}
				return true
			})
			r, done := f.rangeRequest(t, &registry, "bytes=0-", ownerTestProof)
			defer done()
			ctx, cancel := context.WithCancel(r.Context())
			defer cancel()
			r = r.WithContext(ctx)
			w := httptest.NewRecorder()
			finished := make(chan struct{})
			go func() { serveMiniReelRangeMedia(w, r, f.source); close(finished) }()
			select {
			case <-entered:
			case <-time.After(3 * time.Second):
				t.Fatal("no large request")
			}
			switch mode {
			case "revoke":
				registry.apply(2, "", "")
			case "overlap":
				_, release := registry.begin(ownerRequest(http.MethodGet, ownerTestToken, ""), ownerTestToken)
				release()
			case "downstream-cancel":
				cancel()
			}
			select {
			case <-upstreamCancelled:
			case <-time.After(4 * time.Second):
				t.Fatal("upstream did not stop")
			}
			select {
			case <-finished:
			case <-time.After(4 * time.Second):
				t.Fatal("local request did not stop")
			}
			requests, large := f.snapshot()
			if large != 1 {
				t.Fatal("large request retried after revoke")
			}
			if mode == "downstream-cancel" {
				if len(requests) != 2 || w.Body.Len() != int(miniReelRangeChunkBytes) {
					t.Fatal("continued after downstream cancellation")
				}
			} else if len(requests) < 3 || requests[2].start != miniReelRangeChunkBytes || !bytes.Equal(w.Body.Bytes(), f.plain) {
				t.Fatalf("bad downgrade after revoke: size=%d requests=%v", w.Body.Len(), requests)
			}
		})
	}
}

type foregroundShortWriter struct{}

func (foregroundShortWriter) Write(p []byte) (int, error) { return len(p) / 2, io.ErrClosedPipe }

func TestNativeRangeOwnerStreamingDownstreamShortWriteDoesNotRetry(t *testing.T) {
	var registry rangeOwnerRegistry
	registry.apply(1, ownerTestToken, ownerTestProof)
	f := newForegroundFixture(t, nil)
	r, done := f.rangeRequest(t, &registry, "bytes=0-", ownerTestProof)
	defer done()
	g := nativeForegroundRangeGrant(r, true)
	result := f.source.streamForegroundRange(r.Context(), foregroundShortWriter{}, g, miniReelRangeChunkBytes, miniReelRangeChunkBytes+miniReelForegroundRangeBytes-1)
	if !errors.Is(result.err, io.ErrClosedPipe) || result.downgrade || result.next != miniReelRangeChunkBytes+miniReelForegroundRangeScratch/2 {
		t.Fatalf("downstream failure was treated as retry: %+v", result)
	}
	requests, large := f.snapshot()
	if len(requests) != 1 || large != 1 {
		t.Fatalf("unexpected retry: %v", requests)
	}
}
