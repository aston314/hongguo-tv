package main

import (
	"net/http"
	"net/url"
	"strings"
)

// Likes/comments belong to an exact episode; followed_cnt belongs to the series.
// Pointers preserve the difference between a real zero and missing statistics.
type Engagement struct {
	SeriesID     string              `json:"series_id"`
	VideoID      string              `json:"vid"`
	Likes        *int64              `json:"likes"`
	Favorites    *int64              `json:"favorites"`
	Comments     *int64              `json:"comments"`
	EpisodeCover string              `json:"episode_cover,omitempty"`
	Metadata     *EngagementMetadata `json:"metadata,omitempty"`
	RankBadge    string              `json:"rank_badge,omitempty"`
}

// Optional descriptive fields accompany the public episode counters.
type EngagementMetadata struct {
	ContentType       string   `json:"content_type,omitempty"`
	VideoCategoryType string   `json:"video_category_type,omitempty"`
	Tags              []string `json:"tags,omitempty"`
}

func episodeCoverURL(value any) string {
	raw := strings.TrimSpace(asString(value))
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.Host == "" {
		return ""
	}
	return raw
}

func (s *server) engagement(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeError(w, 405, "method not allowed")
		return
	}
	series, vid := r.URL.Query().Get("series_id"), r.URL.Query().Get("vid")
	if !validID(series) || !validID(vid) || series == "0" || vid == "0" {
		writeError(w, 400, "短剧或视频 ID 无效")
		return
	}
	if s.hongguo == nil {
		writeError(w, 502, "统计服务不可用")
		return
	}
	result, err := s.hongguo.playerSeriesEngagement(r.Context(), series, vid)
	if err != nil {
		writeError(w, 502, err.Error())
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true, "data": result})
}
