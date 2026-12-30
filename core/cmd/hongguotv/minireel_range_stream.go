package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
)

const (
	miniReelForegroundRangeBytes   int64 = 4 << 20
	miniReelForegroundRangeScratch       = 64 << 10
)

// Only a trusted, current Media3 GET that begins from zero and completed the
// established first 512KiB may use the larger sequential upstream window.
// Suffix/nonzero requests, resume/seek, rewinds, prefetch and all other
// player/platform paths retain the original small-window behavior.
func nativeForegroundRangeGrant(r *http.Request, startsAtZero bool) *nativeRangeGrant {
	if !startsAtZero || r.Method != http.MethodGet {
		return nil
	}
	grant, _ := r.Context().Value(nativeRangeGrantContextKey{}).(*nativeRangeGrant)
	if !grant.eligible() {
		return nil
	}
	return grant
}

type foregroundRangeResult struct {
	next      int64 // first byte not successfully written to the local player
	downgrade bool
	err       error
}

// streamForegroundRange makes only one large request, bounded to 4MiB, and
// emits at most 64KiB per Write. It never accumulates a large response or
// changes the established small-window retry/auth-refresh implementation.
// A recoverable failure permanently downgrades this local request, beginning
// exactly at the last successful downstream write. Resource identity changes
// and downstream failures are terminal, not grounds for trying another source.
func (source *miniReelRangeSource) streamForegroundRange(ctx context.Context, writer io.Writer, grant *nativeRangeGrant, start, end int64) foregroundRangeResult {
	result := foregroundRangeResult{next: start}
	if start < 0 || end < start || end >= source.Length || end-start+1 > miniReelForegroundRangeBytes {
		result.err = errors.New("invalid foreground byte window")
		return result
	}
	if err := ctx.Err(); err != nil {
		result.err = err
		return result
	}
	if !grant.eligible() {
		result.downgrade = true
		return result
	}
	// Cancelling the foreground owner or a concurrent reader cancels the
	// upstream request, even if it is blocked waiting for HTTP data.
	readCtx, cancel := context.WithCancel(ctx)
	stop := context.AfterFunc(grant.ctx, cancel)
	defer func() { stop(); cancel() }()
	fallback := func() foregroundRangeResult {
		if err := ctx.Err(); err != nil {
			result.err = err
		} else {
			result.downgrade = true
		}
		return result
	}
	source.mu.RLock()
	target := source.URL
	source.mu.RUnlock()
	response, err := miniReelDoRangeWithTimeout(readCtx, target, start, end, source.ETag, miniReelRangeRequestTimeout)
	if err != nil {
		return fallback()
	}
	defer response.Body.Close()
	if !grant.eligible() {
		return fallback()
	}
	etag := strings.TrimSpace(response.Header.Get("ETag"))
	if response.StatusCode != http.StatusPartialContent {
		// A full HTTP 200 with a different validator can indicate a failed
		// If-Range check. Error-page ETags (e.g. expired signed 403) are not
		// media validators and must still use the original refresh path.
		if response.StatusCode == http.StatusOK && etag != "" && etag != source.ETag {
			result.err = errors.New("foreground upstream ETag changed")
			return result
		}
		// No bytes are emitted for a rejected large range. Existing 512KiB
		// fetch handles transient retries, expired signed URL refresh and
		// complete validation from the same resource/offset.
		if response.StatusCode == http.StatusRequestedRangeNotSatisfiable {
			unsatisfied := strings.TrimSpace(response.Header.Get("Content-Range"))
			if unsatisfied != "" && unsatisfied != fmt.Sprintf("bytes */%d", source.Length) {
				result.err = errors.New("foreground upstream media length changed")
				return result
			}
		}
		return fallback()
	}
	gotStart, gotEnd, gotLength, ok := parseMiniReelContentRange(response.Header.Get("Content-Range"))
	if !ok || gotStart != start || gotEnd < gotStart || gotEnd > end || gotLength != source.Length || etag != source.ETag {
		result.err = errors.New("foreground upstream byte range or media identity changed")
		return result
	}
	if gotEnd != end || response.ContentLength != end-start+1 ||
		(strings.TrimSpace(response.Header.Get("Content-Encoding")) != "" && !strings.EqualFold(strings.TrimSpace(response.Header.Get("Content-Encoding")), "identity")) {
		// A clipped/unsupported response is not evidence of contiguous data.
		// Discard its body and let the unchanged small fetch revalidate.
		return fallback()
	}
	buffer := make([]byte, miniReelForegroundRangeScratch)
	for result.next <= end {
		if ctx.Err() != nil || !grant.eligible() {
			return fallback()
		}
		want := int64(len(buffer))
		if remaining := end - result.next + 1; remaining < want {
			want = remaining
		}
		n, readErr := io.ReadFull(response.Body, buffer[:int(want)])
		if ctx.Err() != nil || !grant.eligible() {
			// If ownership was revoked while the body was being read, discard
			// the unread-to-player fragment; fallback starts at result.next.
			return fallback()
		}
		if n > 0 {
			fragment := buffer[:n]
			if err := source.transformRange(result.next, fragment); err != nil {
				result.err = err
				return result
			}
			if ctx.Err() != nil || !grant.eligible() {
				return fallback()
			}
			written, writeErr := writer.Write(fragment)
			if written > 0 {
				result.next += int64(written)
			}
			if writeErr != nil {
				result.err = writeErr
				return result
			}
			if written != n {
				result.err = io.ErrShortWrite
				return result
			}
		}
		if readErr != nil {
			return fallback()
		}
	}
	return result
}
