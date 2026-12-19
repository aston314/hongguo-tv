package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestEpisodeCoverRequiresHTTPSURL(t *testing.T) {
	for _, value := range []any{"http://images.example/cover.jpg", "javascript:alert(1)", "//images.example/cover.jpg", nil} {
		if got := episodeCoverURL(value); got != "" {
			t.Fatalf("unsafe cover URL accepted: %v => %q", value, got)
		}
	}
	if got := episodeCoverURL("  https://images.example/cover.jpg  "); got != "https://images.example/cover.jpg" {
		t.Fatalf("valid cover URL rejected: %q", got)
	}
}

func TestPlayerSeriesEngagementUsesExactEpisodeFromBatch(t *testing.T) {
	var calls []string
	c := newHongguoClient()
	c.apiBase, c.registerBase = "https://local.test", "https://local.test"
	c.httpClient.Transport = miniReelTestRoundTripper(func(r *http.Request) (*http.Response, error) {
		calls = append(calls, r.URL.Path)
		body := ""
		header := make(http.Header)
		switch r.URL.Path {
		case "/service/2/device_register/":
			body = `{"new_user":1,"device_id_str":"7100000000000001","install_id_str":"7100000000000002"}`
			header.Add("Set-Cookie", "ttreq=guest; Path=/; HttpOnly")
		case seriesDetailPlayerPath:
			if r.Method != http.MethodPost {
				t.Fatalf("player batch used %s", r.Method)
			}
			p := directoryFixture(t)
			video := directoryVideo(p)
			video["followed_cnt"] = json.Number("388000")
			video["video_category_type"] = "ai_video"
			video["rec_tags"] = []any{map[string]any{"rec_type": json.Number("9"), "content": "收藏月榜 No.2"}}
			rows := video["video_list"].([]any)
			rows[0].(map[string]any)["digged_count"] = json.Number("999")
			rows[0].(map[string]any)["comment_count"] = json.Number("111")
			rows[3].(map[string]any)["digged_count"] = json.Number("13000")
			rows[3].(map[string]any)["comment_count"] = json.Number("529")
			rows[3].(map[string]any)["episode_cover"] = "https://example.test/episode-4.jpg"
			raw, err := json.Marshal(p)
			if err != nil {
				t.Fatal(err)
			}
			body = string(raw)
		default:
			t.Fatalf("unexpected player stats request %s", r.URL.Path)
		}
		return &http.Response{
			StatusCode: http.StatusOK,
			Header:     header,
			Body:       io.NopCloser(strings.NewReader(body)),
			Request:    r,
		}, nil
	})

	result, err := c.playerSeriesEngagement(context.Background(), directoryFixtureID, "9000000000000000014")
	if err != nil {
		t.Fatal(err)
	}
	if result.SeriesID != directoryFixtureID || result.VideoID != "9000000000000000014" ||
		result.Likes == nil || *result.Likes != 13000 ||
		result.Favorites == nil || *result.Favorites != 388000 ||
		result.Comments == nil || *result.Comments != 529 ||
		result.EpisodeCover != "https://example.test/episode-4.jpg" ||
		result.Metadata == nil || result.Metadata.ContentType != "1004" ||
		result.Metadata.VideoCategoryType != "ai_video" ||
		len(result.Metadata.Tags) != 1 || result.Metadata.Tags[0] != "悬疑" ||
		result.RankBadge != "收藏月榜 No.2" {
		t.Fatalf("player batch stats did not match the requested episode: %+v", result)
	}
	if strings.Join(calls, ",") != "/service/2/device_register/,"+seriesDetailPlayerPath {
		t.Fatalf("unexpected player stats request sequence: %v", calls)
	}

	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/api/v1/player/stats?series_id="+directoryFixtureID+"&vid=9000000000000000014", nil)
	(&server{hongguo: c}).engagement(recorder, request)
	if recorder.Code != http.StatusOK {
		t.Fatalf("stats endpoint returned %d: %s", recorder.Code, recorder.Body.String())
	}
	var response struct {
		OK   bool       `json:"ok"`
		Data Engagement `json:"data"`
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	if !response.OK || response.Data.Likes == nil || *response.Data.Likes != 13000 ||
		response.Data.Favorites == nil || *response.Data.Favorites != 388000 ||
		response.Data.Comments == nil || *response.Data.Comments != 529 ||
		response.Data.Metadata == nil || len(response.Data.Metadata.Tags) != 1 ||
		response.Data.RankBadge != "收藏月榜 No.2" {
		t.Fatalf("stats endpoint did not return player batch counters: %+v", response)
	}
}
