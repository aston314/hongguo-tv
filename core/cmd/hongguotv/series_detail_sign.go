package main

import (
	"net/http"
	"net/url"
	"sort"
)

const (
	seriesDetailPreloadPath = "/novel/player/multi_video_detail/preload/v1"
	seriesDetailPlayerPath  = "/novel/player/multi_video_detail/player/v1"
	seriesDetailSinglePath  = "/novel/player/video_detail/v1/"
)

// The existing Passport envelope now returns an empty body for this public
// metadata endpoints. Reuse the proven V5 primitives, signing every existing
// query field and the exact body; account and playback-model routes retain
// their own profiles. Keep this endpoint choice separate from those signers.
func signSeriesDetailPreload(values url.Values, body []byte, stamp int64) (string, http.Header, error) {
	keys := make([]string, 0, len(values)+1)
	for key := range values {
		if key != "_rticket" {
			keys = append(keys, key)
		}
	}
	sort.Strings(keys)
	keys = append(keys, "_rticket")
	return signPlaybackV5Keys(values, body, stamp, keys)
}
