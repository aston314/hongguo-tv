package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"testing"
)

func TestDiverseRecommendationDynamicCellAndFalseMore(t *testing.T) {
	calls := 0
	c, close := listFixtureClient(func(w http.ResponseWriter, r *http.Request) {
		calls++
		q := r.URL.Query()
		if q.Get("version_code") != "74332" || !strings.Contains(r.UserAgent(), "/74332 ") || q.Get("filter_ids") != "7690163276214176792" {
			t.Error("recommendation envelope incorrect")
		}
		if calls == 1 {
			if r.URL.Path != "/reading/bookapi/bookmall/tab/v1/" || q.Get("cell_id") != "" {
				t.Error("initial recommendation not dynamic")
			}
			ioJSON(w, `{"code":0,"data":{"tab_item":[{"tab_type":99},{"tab_type":16,"client_template":7,"bottom_unlimited":true,"bookstore_id":7650476689721409598,"version_tag":"v2","session_id":"s1","cell_data":[{"cell_id_str":"7650476176527343678","cell_data":[{"video_data":[{"video_detail":{"series_id":"7690163276214176793","series_title":"首批","episode_cnt":12}}]}]}]}]}}`)
		} else {
			if r.URL.Path != "/reading/bookapi/bookmall/cell/change/v1/" || q.Get("cell_id") != "7650476176527343678" || q.Get("plan_id") != "7650476689721409598" || q.Get("version_tag") != "v2" || q.Get("session_id") != "s1" || q.Get("offset") != "0" {
				t.Error("server cursor lost")
			}
			ioJSON(w, `{"code":0,"data":{"has_more":false,"next_offset":6,"session_id":"s2","cell_view":{"cell_data":[{"video_data":[{"video_detail":{"series_id":"7690163276214176794","series_title":"新剧","episode_cnt":11}}]}]}}}`)
		}
	})
	defer close()
	q := url.Values{"channel": {"16"}, "shown": {"7690163276214176792"}}
	first, e := c.DiverseRecommendations(context.Background(), q)
	if e != nil || first.FeedMode != "cell" || !first.HasMore || len(first.Items) != 1 || first.NextOffset != 0 {
		t.Fatal(first, e)
	}
	q.Set("feed_mode", first.FeedMode)
	q.Set("feed_cell", first.FeedCell)
	q.Set("feed_plan", first.FeedPlan)
	q.Set("feed_version", first.FeedVersion)
	q.Set("session_id", first.SessionID)
	second, e := c.DiverseRecommendations(context.Background(), q)
	if e != nil || !second.HasMore || second.NextOffset != 6 || len(second.Items) != 1 || second.SessionID != "s2" {
		t.Fatal(second, e)
	}
}

func TestDiverseCategoryUnsortedAndIndependent(t *testing.T) {
	c, close := listFixtureClient(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" || r.URL.Path != "/reading/distribution/category/landpage/v/" {
			t.Error("wrong endpoint")
		}
		var body struct {
			Scene  string              `json:"req_scene"`
			Select map[string][]string `json:"select_items"`
			Offset int                 `json:"offset"`
			Filter string              `json:"filter_ids"`
		}
		if e := json.NewDecoder(r.Body).Decode(&body); e != nil || body.Scene != "comic_series" || len(body.Select["sort"]) != 0 || len(body.Select["genre"]) != 1 || body.Select["genre"][0] != "comic_series" || body.Offset != 24 || body.Filter != "7690163276214176792" {
			t.Error("bad category request", body, e)
		}
		ioJSON(w, `{"code":0,"data":{"has_more":true,"next_offset":48,"session_id":"s","video_data":[{"series_id":"7690163276214176793","series_title":"新剧","episode_cnt":12}]}}`)
	})
	defer close()
	result, e := c.DiverseRecommendations(context.Background(), url.Values{"channel": {"36"}, "shown": {"7690163276214176792"}, "offset": {"24"}})
	if e != nil || result.FeedMode != "category" || !result.HasMore || result.NextOffset != 48 || len(result.Items) != 1 {
		t.Fatal(result, e)
	}
}

func TestRecommendationRecentDurableAcrossCoreRestarts(t *testing.T) {
	dir := t.TempDir()
	one := newRecommendationRecentStore(dir)
	const first = "7690163276214176792"
	const second = "7690163276214176793"
	scope := recommendationScope("12345678", "16")
	if out := one.filterAndRemember(scope, []Drama{{SeriesID: first}, {SeriesID: first}}); len(out) != 1 {
		t.Fatal(out)
	}
	two := newRecommendationRecentStore(dir)
	if got := two.filters(scope, ""); got != first {
		t.Fatal(got)
	}
	if out := two.filterAndRemember(scope, []Drama{{SeriesID: first}, {SeriesID: second}}); len(out) != 1 || out[0].SeriesID != second {
		t.Fatal(out)
	}
	if out := two.filterAndRemember(recommendationScope("12345679", "16"), []Drama{{SeriesID: first}}); len(out) != 1 {
		t.Fatal(out)
	}
	if out := two.filterAndRemember(recommendationScope("12345678", "36"), []Drama{{SeriesID: first}}); len(out) != 1 {
		t.Fatal(out)
	}
}
