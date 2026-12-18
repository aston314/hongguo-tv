package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"testing"
	"time"
)

// Opt-in production directory -> resolver -> decrypted media check. Never log
// signed URLs, keys, account cookies or raw upstream payloads.
func TestSeriesDirectoryLivePlayback(t *testing.T) {
	if os.Getenv("HONGGUO_LIVE_SERIES_DIRECTORY") != "1" {
		t.Skip("live upstream/media verification is opt-in")
	}
	profile, err := newNativeProfileService(t.TempDir())
	if err != nil {
		t.Fatal("initialize builtin native profile")
	}
	previous := defaultNativeProfile.Swap(profile)
	defer func() { defaultNativeProfile.Store(previous); _ = profile.close(context.Background()) }()
	client := newHongguoClient()
	for _, tc := range []struct {
		series         string
		episode, total int
	}{
		{"7687919221593885758", 1, 76}, {"7687919221593885758", 2, 76},
		{"7687919221593885758", 3, 76}, {"7687919221593885758", 4, 76},
		{"7704857878514895896", 153, 193}, {"7690163276214176792", 209, 209},
		{"7687919221593885758", 1, 76},
	} {
		t.Run(tc.series+"/"+strconv.Itoa(tc.episode), func(t *testing.T) {
			ctx, cancel := context.WithTimeout(context.Background(), 100*time.Second)
			defer cancel()
			detail, err := client.SeriesDetail(ctx, tc.series)
			if err != nil || len(detail.VidList) != tc.total || len(detail.Episodes) != tc.total {
				t.Fatalf("directory failed: %v count=%d", err, len(detail.VidList))
			}
			vid := detail.VidList[tc.episode-1]
			if tc.episode == 153 && vid != "7704857946630409240" {
				t.Fatal("known episode identity changed")
			}
			started := time.Now()
			options, err := miniReelNativeOptionsWithSources(ctx, vid, "default", "1004", miniReelProductionSources())
			if err != nil {
				d := playbackPreparationDetails(err)
				t.Fatalf("resolve failed stage=%s code=%s business=%s", d.Stage, d.Code, d.BusinessCode)
			}
			option, err := selectMiniReelQuality(options, "1080P", true)
			if err != nil {
				t.Fatal("no compatible media quality")
			}
			resolveMS := time.Since(started).Milliseconds()
			file := filepath.Join(t.TempDir(), "episode.mp4")
			if downloadMiniReelMedia(ctx, option.URL, file) != nil {
				t.Fatal("media download failed")
			}
			if len(option.Key) > 0 && decryptMiniReelMP4(file, option.Key) != nil {
				t.Fatal("media decryption failed")
			}
			info, err := os.Stat(file)
			if err != nil || info.Size() < 1024*1024 {
				t.Fatal("media did not reach 1 MiB")
			}
			raw, err := exec.CommandContext(ctx, "ffprobe", "-v", "error", "-show_entries", "stream=codec_name,codec_type,width,height:format=duration,size", "-of", "json", file).Output()
			if err != nil {
				t.Fatal("media probe failed")
			}
			var media struct {
				Streams []struct {
					CodecName     string `json:"codec_name"`
					CodecType     string `json:"codec_type"`
					Width, Height int
				}
				Format map[string]string
			}
			if json.Unmarshal(raw, &media) != nil {
				t.Fatal("media metadata invalid")
			}
			video, audio := false, false
			var actualWidth, actualHeight int
			for _, s := range media.Streams {
				if s.CodecType == "video" && (s.CodecName == "hevc" || s.CodecName == "h264") {
					video = true
					actualWidth, actualHeight = s.Width, s.Height
				}
				if s.CodecType == "audio" {
					audio = true
				}
			}
			if !video || !audio {
				t.Fatal("missing compatible video or audio")
			}
			output, err := exec.CommandContext(ctx, "ffmpeg", "-nostdin", "-v", "error", "-xerror", "-i", file, "-map", "0:v:0", "-map", "0:a:0?", "-f", "null", "-").CombinedOutput()
			if err != nil || len(bytes.TrimSpace(output)) != 0 {
				t.Fatal("full media decode failed")
			}
			t.Logf("directory=%d episode=%d vid=%s codec=%s resolution=%dx%d resolve_ms=%d bytes=%d duration=%s full_decode=true", tc.total, tc.episode, vid, option.Codec, actualWidth, actualHeight, resolveMS, info.Size(), media.Format["duration"])
		})
	}
}

// This isolates the newly added fallback: the first two App directory routes
// are forced to return 502 while the player batch route reaches the live
// service. It verifies the request profile and full directory for a known
// 419-episode series without downloading media.
func TestSeriesDirectoryLivePlayerBatchAfter502(t *testing.T) {
	if os.Getenv("HONGGUO_LIVE_SERIES_DIRECTORY") != "1" {
		t.Skip("live upstream verification is opt-in")
	}
	const seriesID = "7712778124802411582"
	profile, err := newNativeProfileService(t.TempDir())
	if err != nil {
		t.Fatal("initialize builtin native profile")
	}
	previous := defaultNativeProfile.Swap(profile)
	defer func() { defaultNativeProfile.Store(previous); _ = profile.close(context.Background()) }()
	client := newHongguoClient()
	base := http.DefaultTransport
	client.httpClient.Transport = miniReelTestRoundTripper(func(r *http.Request) (*http.Response, error) {
		if r.URL.Path == seriesDetailPreloadPath || r.URL.Path == seriesDetailSinglePath {
			return &http.Response{
				StatusCode: http.StatusBadGateway,
				Header:     make(http.Header),
				Body:       http.NoBody,
				Request:    r,
			}, nil
		}
		resp, err := base.RoundTrip(r)
		if resp != nil {
			raw, readErr := io.ReadAll(resp.Body)
			_ = resp.Body.Close()
			if readErr != nil {
				return nil, readErr
			}
			resp.Body = io.NopCloser(bytes.NewReader(raw))
			t.Logf("live route path=%s host=%s status=%d bytes=%d", r.URL.Path, r.URL.Host, resp.StatusCode, len(raw))
		}
		return resp, err
	})
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	detail, err := client.SeriesDetail(ctx, seriesID)
	if err != nil {
		t.Fatalf("player batch fallback failed after simulated 502s: %v", err)
	}
	if detail.SeriesID != seriesID || detail.Title != "大乾烽商录" || detail.EpisodeCount != 419 || len(detail.Episodes) != 419 || len(detail.VidList) != 419 {
		t.Fatalf("player batch returned an incomplete or mismatched directory: title=%q count=%d episodes=%d vids=%d", detail.Title, detail.EpisodeCount, len(detail.Episodes), len(detail.VidList))
	}
	seen := make(map[string]bool, len(detail.VidList))
	for i, id := range detail.VidList {
		if !validID(id) || seen[id] || detail.Episodes[i].Index != i+1 {
			t.Fatalf("player batch directory invalid at episode %d", i+1)
		}
		seen[id] = true
	}
	// Exercise the actual next-episode handoff too: a valid directory is useful
	// only if its second VID reaches the existing playback resolver.
	options, err := miniReelNativeOptionsWithSources(ctx, detail.VidList[1], "default", "1004", miniReelProductionSources())
	if err != nil {
		d := playbackPreparationDetails(err)
		t.Fatalf("second episode playback resolution failed stage=%s code=%s status=%v", d.Stage, d.Code, d.HTTPStatus)
	}
	option, err := selectMiniReelQuality(options, "", true)
	if err != nil || option.URL == "" {
		t.Fatal("second episode did not return a playable source")
	}
	t.Logf("live player batch fallback recovered %d consecutive episodes after simulated HTTP 502; episode 2 playback source resolved", len(detail.Episodes))
}

func TestSeriesDirectoryLiveEngagement(t *testing.T) {
	if os.Getenv("HONGGUO_LIVE_SERIES_DIRECTORY") != "1" {
		t.Skip("live upstream verification is opt-in")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	for _, sample := range []struct {
		series    string
		count     int
		positions []int
	}{
		{"7687919221593885758", 76, []int{1, 2, 4, 76}},
		{"7704857878514895896", 193, []int{1, 2, 153, 193}},
		{"7690163276214176792", 209, []int{1, 2, 209}},
	} {
		detail, err := newHongguoClient().SeriesDetail(ctx, sample.series)
		if err != nil || len(detail.VidList) != sample.count {
			t.Fatalf("directory failed for %s", sample.series)
		}
		for _, episode := range sample.positions {
			client := newPassportClient(accountSession{DeviceID: miniReelRandomID(), InstallID: miniReelRandomID(), Cookies: map[string]string{}})
			stats, err := client.Engagement(ctx, sample.series, detail.VidList[episode-1])
			if err != nil || stats.SeriesID != sample.series || stats.VideoID != detail.VidList[episode-1] || stats.Likes == nil || stats.Favorites == nil || stats.Comments == nil {
				t.Fatalf("statistics missing or mismatched for %s episode %d", sample.series, episode)
			}
			t.Logf("directory=%d episode=%d likes=%d favorites=%d comments=%d", sample.count, episode, *stats.Likes, *stats.Favorites, *stats.Comments)
		}
	}
}
