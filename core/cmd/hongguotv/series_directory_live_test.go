package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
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

// Opt-in production check that every episode of a long directory exposes its
// own still. Covers are signed, so only hashes and counts are logged.
func TestSeriesDirectoryLiveEpisodeCovers(t *testing.T) {
	if os.Getenv("HONGGUO_LIVE_SERIES_DIRECTORY") != "1" {
		t.Skip("live upstream verification is opt-in")
	}
	const series, total = "7717144511784176702", 200
	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
	defer cancel()
	detail, err := newHongguoClient().SeriesDetail(ctx, series)
	if err != nil || len(detail.Episodes) != total || len(detail.VidList) != total {
		t.Fatalf("directory failed: %v episodes=%d", err, len(detail.Episodes))
	}
	distinct := make(map[string]struct{}, total)
	for i, episode := range detail.Episodes {
		if episode.Index != i+1 || episode.VideoID != detail.VidList[i] {
			t.Fatalf("episode %d identity changed", i+1)
		}
		cover, err := url.Parse(episode.CoverURL)
		if episode.CoverURL == "" || err != nil || cover.Scheme != "https" || cover.Host == "" {
			t.Fatalf("episode %d has no usable cover", i+1)
		}
		distinct[episodeCoverHash(episode.CoverURL)] = struct{}{}
	}
	// player/stats reports the same still through an independent endpoint.
	for _, position := range []int{1, total / 2, total} {
		client := newPassportClient(accountSession{DeviceID: miniReelRandomID(), InstallID: miniReelRandomID(), Cookies: map[string]string{}})
		stats, err := client.Engagement(ctx, series, detail.VidList[position-1])
		if err != nil || stats.EpisodeCover == "" {
			t.Fatalf("episode %d statistics lack a cover", position)
		}
		if got, want := episodeCoverHash(stats.EpisodeCover), episodeCoverHash(detail.Episodes[position-1].CoverURL); got != want {
			t.Fatalf("episode %d cover disagrees with statistics", position)
		}
	}
	t.Logf("directory=%d episodes_with_cover=%d distinct_covers=%d", total, len(detail.Episodes), len(distinct))
}

// Opt-in dump of every per-episode still for one series so the raw URLs can be
// inspected by hand. Run with -v to see one line per episode.
func TestSeriesDirectoryLiveEpisodeCoverDump(t *testing.T) {
	if os.Getenv("HONGGUO_LIVE_SERIES_DIRECTORY") != "1" {
		t.Skip("live upstream verification is opt-in")
	}
	const series = "7717144511784176702"
	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
	defer cancel()
	detail, err := newHongguoClient().SeriesDetail(ctx, series)
	if err != nil {
		t.Fatalf("directory failed: %v", err)
	}
	t.Logf("series=%s title=%s episodes=%d", series, detail.Title, len(detail.Episodes))
	for _, episode := range detail.Episodes {
		t.Logf("index=%d vid=%s cover=%s", episode.Index, episode.VideoID, episode.CoverURL)
	}
}

// episodeCoverHash identifies the underlying image while ignoring the CDN host
// and size template that upstream rotates between endpoints.
func episodeCoverHash(cover string) string {
	parsed, err := url.Parse(cover)
	if err != nil {
		return ""
	}
	path := parsed.Path
	if index := strings.IndexByte(path, '~'); index >= 0 {
		path = path[:index]
	}
	return path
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
