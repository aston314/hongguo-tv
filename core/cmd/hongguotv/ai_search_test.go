package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func aiFixturePayload(t *testing.T, title string) string {
	t.Helper()
	inner, err := json.Marshal(map[string]any{
		"message": "为你找到了适合的短剧\n推荐理由\n<data-block id=\"reason-1\"></data-block>",
		"text_tags": []any{map[string]any{"TagInfo": map[string]any{
			"TagID": "reason-1", "Data": map[string]any{"CellData": []any{map[string]any{"video_data": []any{map[string]any{
				"series_id": "7690163276214176792", "title": title, "cover": "https://example.com/cover.jpg",
				"episode_cnt": 24, "video_desc": "女主重生后改变命运", "rec_text": "热度 99",
				"sub_title_list": []any{map[string]any{"content": "重生"}, map[string]any{"content": "复仇"}},
			}}}}},
		}}},
	})
	if err != nil {
		t.Fatal(err)
	}
	outer, err := json.Marshal(map[string]any{"event_body": map[string]any{
		"extra": map[string]any{"answer_card_stage": "preview"}, "msg_data": string(inner),
	}})
	if err != nil {
		t.Fatal(err)
	}
	return string(outer)
}

func TestAISearchAccumulatorParsesSSERecommendations(t *testing.T) {
	acc := newAISearchAccumulator("女主重生复仇")
	frames := []string{"event: message\ndata: " + aiFixturePayload(t, "重生归来") + "\n\n", "event: done\ndata: [DONE]\n\n"}
	for _, frame := range frames {
		for _, line := range strings.Split(frame, "\n") {
			if err := acc.feedLine(line); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := acc.finish(); err != nil {
		t.Fatal(err)
	}
	result := acc.result()
	if result.Summary == "" || len(result.Items) != 1 {
		t.Fatalf("unexpected result: %+v", result)
	}
	item := result.Items[0]
	if item.SeriesID != "7690163276214176792" || item.Title != "重生归来" || item.EpisodeCount != 24 {
		t.Fatalf("unexpected item: %+v", item)
	}
	if item.Reason != "推荐理由" || len(item.Tags) != 3 {
		t.Fatalf("recommendation metadata not parsed: %+v", item)
	}
}

func TestAISearchDeduplicatesSeries(t *testing.T) {
	acc := newAISearchAccumulator("测试")
	msg, err := json.Marshal(map[string]any{"message": "简介", "text_tags": []any{map[string]any{"TagInfo": map[string]any{
		"TagID": "1", "Data": map[string]any{"CellData": []any{map[string]any{"video_data": []any{
			map[string]any{"series_id": "7690163276214176792", "title": "同一部剧", "episode_cnt": 1},
			map[string]any{"series_id": "7690163276214176792", "title": "同一部剧", "episode_cnt": 1},
		}}}},
	}}}})
	if err != nil {
		t.Fatal(err)
	}
	payloadBytes, err := json.Marshal(map[string]any{"event_body": map[string]any{"extra": map[string]any{"answer_card_stage": "generating"}, "msg_data": string(msg)}})
	if err != nil {
		t.Fatal(err)
	}
	if err := acc.feedLine("data: " + string(payloadBytes)); err != nil {
		t.Fatal(err)
	}
	if err := acc.feedLine(""); err != nil {
		t.Fatal(err)
	}
	if got := len(acc.result().Items); got != 1 {
		t.Fatalf("duplicate series was not removed: %d", got)
	}
}

func TestAISearchUsesSignedSSERequest(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != aiSearchPath {
			t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
		}
		if r.Header.Get("X-Gorgon") == "" || r.Header.Get("Content-Type") == "" {
			t.Errorf("signed headers missing: %v", r.Header)
		}
		if r.Header.Get("X-Tt-Token") != "" {
			t.Errorf("AI search must not send the account token")
		}
		if cookie, err := r.Cookie("sessionid"); err == nil && cookie.Value != "" {
			t.Errorf("AI search must not send the account session cookie")
		}
		if cookie, err := r.Cookie("install_id"); err != nil || cookie.Value != "7391234567890123457" {
			t.Errorf("AI search must retain registered device identity, got %v, %v", cookie, err)
		}
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, "event: message\ndata: "+aiFixturePayload(t, "真实剧集")+"\n\n")
		fmt.Fprint(w, "event: done\ndata: [DONE]\n\n")
	}))
	defer server.Close()
	client := &passportClient{
		http:    server.Client(),
		base:    server.URL,
		session: accountSession{
			DeviceID: "7391234567890123456", InstallID: "7391234567890123457",
			Registered: true, Token: "test-account-token",
			Cookies: map[string]string{"sessionid": "test-account-session", "install_id": "7391234567890123457"},
		},
	}
	result, err := client.AISearch(context.Background(), "重生复仇")
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Items) != 1 || result.Items[0].Title != "真实剧集" {
		t.Fatalf("unexpected AI result: %+v", result)
	}
}
