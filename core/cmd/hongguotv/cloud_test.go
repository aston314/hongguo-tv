package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestAccountIDsRejectAllZeroAndCloudSyncSkipsDeletedRows(t *testing.T) {
	for _, id := range []string{"0", "00", "0000000000000000000"} {
		if validID(id) {
			t.Fatalf("all-zero ID accepted: %q", id)
		}
	}
	for _, id := range []string{"1", "000123", "7690163276214176792"} {
		if !validID(id) {
			t.Fatalf("valid ID rejected: %q", id)
		}
	}

	c, close := listFixtureClient(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/reading/bookapi/read_history/list/v":
			ioJSON(w, `{"code":0,"data":{"data_list":[
				{"book_id_str":"000000","vid":"000000","vid_index":1,"read_timestamp_ms":1700000000000},
				{"book_id_str":"7690163276214176792","vid":"7654933376318589977","vid_index":1,"read_timestamp_ms":1700000000000,"is_deleted":true},
				{"book_id_str":"7690163276214176794","vid":"7654933376318589977","vid_index":1,"read_timestamp_ms":1700000000000}
			],"has_more":false}}`)
		case "/reading/bookapi/bookshelf/video/list/v":
			ioJSON(w, `{"code":0,"data":{"video_shelf_info":[
				{"series_id":"000000","collect_time":1700000000},
				{"series_id":"7690163276214176792","deleted":"1","collect_time":1700000000},
				{"series_id":"7690163276214176794","collect_time":1700000000}
			]}}`)
		case "/novel/player/multi_video_detail/preload/v1", "/reading/bookapi/read_progress/get/v":
			ioJSON(w, `{"code":0,"data":{},"video_data":[]}`)
		default:
			t.Errorf("unexpected cloud route: %s", r.URL.Path)
		}
	})
	defer close()
	snapshot, err := c.pullLibrary(context.Background(), "123456789", LibraryData{}, nil)
	if err != nil || len(snapshot.Entries) != 1 || snapshot.Entries[0].Drama.SeriesID != "7690163276214176794" {
		t.Fatalf("invalid/deleted cloud rows were not filtered: entries=%+v err=%v", snapshot.Entries, err)
	}
}

func TestCloudRowIDSkipsZeroAndUsesFallbackFields(t *testing.T) {
	for _, row := range []map[string]any{
		{"book_id_str": "0", "book_id": fixtureSeries},
		{"series_id_str": "0", "series_id": fixtureSeries},
		{"id": fixtureSeries},
	} {
		if got := cloudRowID(row); got != fixtureSeries {
			t.Fatalf("cloudRowID(%v) = %q, want %q", row, got, fixtureSeries)
		}
	}
	if got := cloudRowID(map[string]any{"book_id_str": "0", "series_id": "0000"}); got != "0" {
		t.Fatalf("all-zero fallback changed unexpectedly: %q", got)
	}
}

func TestCloudPullUsesFallbackIDs(t *testing.T) {
	c, close := listFixtureClient(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/reading/bookapi/read_history/list/v":
			ioJSON(w, fmt.Sprintf(`{"code":0,"data":{"data_list":[{"book_id_str":"0","book_id":%q,"book_name":"回退历史","vid":%q,"vid_index":1,"read_timestamp_ms":1700000000000}],"has_more":false}}`, fixtureSeries, fixtureVideo))
		case "/reading/bookapi/bookshelf/video/list/v":
			ioJSON(w, fmt.Sprintf(`{"code":0,"data":{"video_shelf_info":[{"series_id_str":"0","series_id":%q,"collect_time":1700000000}]}}`, fixtureSeries))
		case "/reading/bookapi/read_progress/get/v":
			ioJSON(w, `{"code":0,"video_data":[]}`)
		case "/novel/player/multi_video_detail/preload/v1":
			ioJSON(w, fmt.Sprintf(`{"code":0,"data":{%q:{"video_data":{"series_id_str":"0","series_id":%q,"series_title":"回退收藏"}}}}`, fixtureSeries, fixtureSeries))
		default:
			t.Errorf("unexpected cloud route: %s", r.URL.Path)
		}
	})
	defer close()
	snapshot, err := c.pullLibrary(context.Background(), "123456789", LibraryData{}, nil)
	if err != nil || len(snapshot.Entries) != 1 || snapshot.Entries[0].Drama.SeriesID != fixtureSeries ||
		!snapshot.HistoryIDs[fixtureSeries] || !snapshot.FavoriteIDs[fixtureSeries] {
		t.Fatalf("fallback IDs were not used: entries=%+v history=%v favorites=%v err=%v",
			snapshot.Entries, snapshot.HistoryIDs, snapshot.FavoriteIDs, err)
	}
}

func TestCloudEmptySnapshotPreservesExistingMemberships(t *testing.T) {
	s, err := newLibraryStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	s.data.Entries = []LibraryEntry{{
		Drama:        Drama{SeriesID: fixtureSeries, Title: "本地记录"},
		Episode:      3,
		VideoID:      fixtureVideo,
		LastPlayedAt: 1700000000000,
		FavoriteAt:   1700000000000,
	}}
	if err := s.mergeCloudSnapshot(cloudLibrarySnapshot{
		HistoryIDs:        map[string]bool{},
		FavoriteIDs:       map[string]bool{},
		HistoryComplete:   false,
		FavoritesComplete: false,
		CompletenessKnown: true,
	}, 0); err != nil {
		t.Fatal(err)
	}
	got := s.snapshot().Entries
	if len(got) != 1 || got[0].LastPlayedAt == 0 || got[0].FavoriteAt == 0 || got[0].Episode != 3 {
		t.Fatalf("transient empty snapshot erased local memberships: %+v", got)
	}
}

func TestCloudExplicitSoftDeleteClearsLocalMembership(t *testing.T) {
	c, close := listFixtureClient(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/reading/bookapi/read_history/list/v":
			ioJSON(w, fmt.Sprintf(`{"code":0,"data":{"data_list":[{"book_id_str":%q,"is_deleted":true}],"has_more":false}}`, fixtureSeries))
		case "/reading/bookapi/bookshelf/video/list/v":
			ioJSON(w, fmt.Sprintf(`{"code":0,"data":{"video_shelf_info":[{"series_id":%q,"deleted":"1"}]}}`, fixtureSeries))
		case "/reading/bookapi/read_progress/get/v":
			ioJSON(w, `{"code":0,"video_data":[]}`)
		default:
			t.Errorf("unexpected cloud route: %s", r.URL.Path)
		}
	})
	defer close()
	local := LibraryData{Entries: []LibraryEntry{{
		Drama:   Drama{SeriesID: fixtureSeries, Title: "待删除"},
		Episode: 2, VideoID: fixtureVideo, LastPlayedAt: 1700000000000,
		FavoriteAt: 1700000000000,
	}}}
	snapshot, err := c.pullLibrary(context.Background(), "123456789", local, nil)
	if err != nil {
		t.Fatal(err)
	}
	store, err := newLibraryStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	store.data = local
	if err := store.mergeCloudSnapshot(snapshot, 0); err != nil {
		t.Fatal(err)
	}
	if got := len(store.snapshot().Entries); got != 0 {
		t.Fatalf("explicit soft delete did not clear local record: %d", got)
	}
}

func TestLibraryLoadDropsAllZeroSeriesEntries(t *testing.T) {
	dir := t.TempDir()
	body := []byte(`{"version":1,"entries":[
		{"drama":{"series_id":"000000","title":"脏数据"},"last_played_at":1},
		{"drama":{"series_id":"7690163276214176792","title":"正常数据"},"last_played_at":2}
	]}`)
	if err := os.WriteFile(filepath.Join(dir, "library.json"), body, 0600); err != nil {
		t.Fatal(err)
	}
	store, err := newLibraryStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	entries := store.snapshot().Entries
	if len(entries) != 1 || entries[0].Drama.SeriesID != "7690163276214176792" {
		t.Fatalf("invalid local entry remained: %+v", entries)
	}
}

func TestCloudHistoryPreservesOfficialAndSavedSeasonNumbers(t *testing.T) {
	for _, fixture := range []struct {
		serverSeason int
		title        string
		savedSeason  int
	}{
		{0, "基础剧名", 13},
		{13, "基础剧名", 0},
		{13, "", 2},
		{0, "", 13},
	} {
		c, close := listFixtureClient(func(w http.ResponseWriter, r *http.Request) {
			switch r.URL.Path {
			case "/reading/bookapi/read_history/list/v":
				ioJSON(w, fmt.Sprintf(`{"code":0,"data":{"data_list":[{"book_id_str":"7690163276214176792","book_name":%q,"vid_index":1,"read_timestamp_ms":1700000000000,"season_index":%d,"is_multi_season":%t}],"has_more":false}}`, fixture.title, fixture.serverSeason, fixture.serverSeason > 0))
			case "/reading/bookapi/bookshelf/video/list/v":
				ioJSON(w, `{"code":0,"data":{"video_shelf_info":[]}}`)
			case "/reading/bookapi/read_progress/get/v":
				ioJSON(w, `{"code":0,"video_data":[]}`)
			default:
				t.Error("unexpected route")
			}
		})
		local := LibraryData{}
		if fixture.savedSeason > 0 {
			local.Entries = []LibraryEntry{{Drama: Drama{SeriesID: fixtureSeries, Title: "基础剧名", SeasonIndex: fixture.savedSeason, MultiSeason: true}}}
		}
		rows, e := c.pullLibrary(context.Background(), "123456789", local, nil)
		close()
		if e != nil || len(rows.Entries) != 1 || rows.Entries[0].Drama.SeasonIndex != 13 || !rows.Entries[0].Drama.MultiSeason {
			t.Fatal("history sync lost confirmed season", e)
		}
	}
}

func TestCloudHistoryBeyondFivePagesAndOfficialCursorFallback(t *testing.T) {
	for _, missingCursor := range []bool{false, true} {
		t.Run(fmt.Sprint(missingCursor), func(t *testing.T) {
			pages := 0
			c, close := listFixtureClient(func(w http.ResponseWriter, r *http.Request) {
				switch r.URL.Path {
				case "/reading/bookapi/read_history/list/v":
					if r.URL.Query().Get("limit") != "0" || r.URL.Query().Get("offset") != fmt.Sprint(pages*500) {
						t.Error("wrong official history cursor")
					}
					next := (pages + 1) * 500
					if missingCursor {
						next = 0
					}
					pages++
					ioJSON(w, fmt.Sprintf(`{"code":0,"data":{"data_list":[{"book_id_str":"76901632762141767%d","book_name":"分页剧","vid_index":1,"read_timestamp_ms":1700000000000}],"has_more":%t,"next_offset":%d}}`, 90+pages, pages < 6, next))
				case "/reading/bookapi/bookshelf/video/list/v":
					ioJSON(w, `{"code":0,"data":{"video_shelf_info":[]}}`)
				case "/reading/bookapi/read_progress/get/v":
					ioJSON(w, `{"code":0,"video_data":[]}`)
				default:
					t.Error("unexpected cloud route")
				}
			})
			defer close()
			rows, err := c.pullLibrary(context.Background(), "123456789", LibraryData{}, nil)
			if err != nil || pages != 6 || len(rows.Entries) != 6 {
				t.Fatalf("incomplete history: pages=%d count=%d err=%v", pages, len(rows.Entries), err)
			}
		})
	}
}

func TestCloudIncompleteHistoryNeverReturnsPartialSnapshot(t *testing.T) {
	for _, repeated := range []bool{false, true} {
		calls := 0
		c, close := listFixtureClient(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/reading/bookapi/read_history/list/v" {
				t.Error("partial history must not continue syncing")
			}
			calls++
			if !repeated {
				ioJSON(w, `{"code":0,"data":{"data_list":[],"has_more":true}}`)
				return
			}
			ioJSON(w, `{"code":0,"data":{"data_list":[{"book_id_str":"7690163276214176792","vid_index":1,"read_timestamp_ms":1700000000000}],"has_more":true}}`)
		})
		rows, err := c.pullLibrary(context.Background(), "123456789", LibraryData{}, nil)
		close()
		if err == nil || len(rows.Entries) != 0 || calls > 2 {
			t.Fatal("incomplete page acknowledged or retried indefinitely")
		}
	}
}

func TestCloudBatchMetadataAndUnavailableFavorite(t *testing.T) {
	const other = "7690163276214176794"
	c, close := listFixtureClient(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/reading/bookapi/read_history/list/v":
			ioJSON(w, `{"code":0,"data":{"data_list":[],"has_more":false}}`)
		case "/reading/bookapi/bookshelf/video/list/v":
			ioJSON(w, `{"code":0,"data":{"video_shelf_info":[{"series_id":"7690163276214176792","collect_time":1700000000},{"series_id":"7690163276214176794","collect_time":1699999900}]}}`)
		case "/novel/player/multi_video_detail/preload/v1":
			var body map[string]any
			json.NewDecoder(r.Body).Decode(&body)
			biz, _ := asMap(body["biz_param"])
			if r.Method != "POST" || body["dr_scene"] != "preload" || body["series_id"] != fixtureSeries+","+other || biz["source"] != float64(7) || biz["detail_page_version"] != float64(0) {
				t.Error("wrong batch metadata protocol")
			}
			ioJSON(w, `{"code":0,"data":{"7690163276214176792":{"video_data":{"series_id_str":"7690163276214176792","series_title":"批量收藏","episode_cnt":80,"series_cover":"https://example.com/poster.jpg"}}}}`)
		case "/reading/bookapi/read_progress/get/v":
			ioJSON(w, `{"code":0,"video_data":[]}`)
		default:
			t.Error("unexpected cloud request")
		}
	})
	defer close()
	rows, err := c.pullLibrary(context.Background(), "123456789", LibraryData{}, nil)
	if err != nil || len(rows.Entries) != 2 {
		t.Fatalf("lost favorite when metadata omitted: count=%d %v", len(rows.Entries), err)
	}
	byID := map[string]LibraryEntry{}
	for _, r := range rows.Entries {
		byID[r.Drama.SeriesID] = r
	}
	if byID[fixtureSeries].Drama.Title != "批量收藏" || byID[fixtureSeries].FavoriteAt != 1700000000000 || !byID[other].Drama.MetadataPending || byID[other].FavoriteAt <= 0 {
		t.Fatal("metadata/timestamp lost")
	}
	s, _ := newLibraryStore(t.TempDir())
	if err := s.mergeCloudSnapshot(rows, 0); err != nil {
		t.Fatal(err)
	}
	if len(s.snapshot().Entries) != 2 || s.snapshot().Entries[0].FavoriteAt <= 0 {
		t.Fatal("zero sync stamp erased cloud favorite")
	}
	row := byID[other]
	row.Drama = Drama{SeriesID: other, Title: "重试已加载"}
	if err := s.mergeCloud([]LibraryEntry{byID[fixtureSeries], row}, 0); err != nil {
		t.Fatal(err)
	}
	for _, e := range s.snapshot().Entries {
		if e.Drama.SeriesID == other && (e.Drama.MetadataPending || e.Drama.Title != "重试已加载") {
			t.Fatal("metadata retry not merged")
		}
	}
}

func TestCloudSparseMetadataKeepsSavedCardFields(t *testing.T) {
	c, close := listFixtureClient(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/reading/bookapi/read_history/list/v":
			ioJSON(w, `{"code":0,"data":{"data_list":[],"has_more":false}}`)
		case "/reading/bookapi/bookshelf/video/list/v":
			ioJSON(w, fmt.Sprintf(`{"code":0,"data":{"video_shelf_info":[{"series_id":%q,"collect_time":1700000000}]}}`, fixtureSeries))
		case "/novel/player/multi_video_detail/preload/v1":
			ioJSON(w, fmt.Sprintf(`{"code":0,"data":{%q:{"video_data":{"series_id_str":%q,"series_title":"新标题"}}}}`, fixtureSeries, fixtureSeries))
		case "/reading/bookapi/read_progress/get/v":
			ioJSON(w, `{"code":0,"video_data":[]}`)
		default:
			t.Errorf("unexpected cloud route: %s", r.URL.Path)
		}
	})
	defer close()
	local := LibraryData{Entries: []LibraryEntry{{
		Drama: Drama{
			SeriesID:        fixtureSeries,
			Title:           "旧标题",
			Cover:           "https://example.com/saved.jpg",
			MetadataPending: true,
		},
		FavoriteAt: 1700000000000,
	}}}
	snapshot, err := c.pullLibrary(context.Background(), "123456789", local, nil)
	if err != nil || len(snapshot.Entries) != 1 {
		t.Fatalf("sparse metadata pull failed: entries=%+v err=%v", snapshot.Entries, err)
	}
	entry := snapshot.Entries[0]
	if entry.Drama.Title != "新标题" || entry.Drama.Cover != "https://example.com/saved.jpg" || entry.Drama.MetadataPending {
		t.Fatalf("saved card fields were overwritten: %+v", entry.Drama)
	}
}

func TestCloudMetadataAcceptsCommonResponseWrappers(t *testing.T) {
	for name, payload := range map[string]string{
		"top_level_list": fmt.Sprintf(`{"code":0,"video_data":[{"series_id_str":%q,"series_title":"包装剧"}]}`, fixtureSeries),
		"video_data_map": fmt.Sprintf(`{"code":0,"data":{"video_data":{%q:{"series_id_str":%q,"series_title":"包装剧"}}}}`, fixtureSeries, fixtureSeries),
		"nested_data":    fmt.Sprintf(`{"code":0,"data":{"data":{%q:{"video_data":{"series_id_str":%q,"series_title":"包装剧"}}}}}`, fixtureSeries, fixtureSeries),
	} {
		t.Run(name, func(t *testing.T) {
			c, close := listFixtureClient(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/novel/player/multi_video_detail/preload/v1" {
					t.Errorf("unexpected cloud route: %s", r.URL.Path)
					return
				}
				ioJSON(w, payload)
			})
			cards, err := c.libraryMetadata(context.Background(), []string{fixtureSeries})
			close()
			if err != nil || cards[fixtureSeries].Title != "包装剧" {
				t.Fatalf("wrapper %s not parsed: cards=%v err=%v", name, cards, err)
			}
		})
	}
}

func TestCloudMissingFavoritesUseBoundedPublicDetailsFallback(t *testing.T) {
	var detailCalls atomic.Int32
	public := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/detail" {
			t.Errorf("unexpected public detail route: %s", r.URL.Path)
			http.NotFound(w, r)
			return
		}
		detailCalls.Add(1)
		w.Header().Set("Content-Type", "text/html")
		fmt.Fprintf(w, `<script>window._ROUTER_DATA = {"loaderData":{"detail_page":{"seriesDetail":{"series_id":%q,"series_name":"补全收藏","series_cover":"https://example.com/recovered.jpg","episode_cnt":1,"vid_list":[%q]}}}};</script>`, r.URL.Query().Get("series_id"), fixtureVideo)
	}))
	defer public.Close()
	details := newHongguoClient()
	details.webBase = public.URL
	details.httpClient = public.Client()
	c, close := listFixtureClient(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/reading/bookapi/read_history/list/v":
			ioJSON(w, `{"code":0,"data":{"data_list":[],"has_more":false}}`)
		case "/reading/bookapi/bookshelf/video/list/v":
			rows := make([]map[string]any, 10)
			for i := range rows {
				rows[i] = map[string]any{"series_id": fmt.Sprintf("90000000000000000%02d", i), "collect_time": 1700000000}
			}
			json.NewEncoder(w).Encode(map[string]any{"code": 0, "data": map[string]any{"video_shelf_info": rows}})
		case "/novel/player/multi_video_detail/preload/v1":
			ioJSON(w, `{"code":0,"data":{}}`)
		case "/reading/bookapi/read_progress/get/v":
			ioJSON(w, `{"code":0,"video_data":[]}`)
		default:
			t.Errorf("unexpected cloud route: %s", r.URL.Path)
		}
	})
	defer close()
	snapshot, err := c.pullLibrary(context.Background(), "123456789", LibraryData{}, details)
	if err != nil || len(snapshot.Entries) != 10 || detailCalls.Load() != 8 {
		t.Fatalf("unbounded or failed fallback: entries=%d calls=%d err=%v", len(snapshot.Entries), detailCalls.Load(), err)
	}
	recovered, pending := 0, 0
	for _, entry := range snapshot.Entries {
		if entry.FavoriteAt == 0 {
			t.Fatal("metadata fallback lost favorite membership")
		}
		if entry.Drama.MetadataPending {
			pending++
		} else if entry.Drama.Title == "补全收藏" && entry.Drama.Cover == "https://example.com/recovered.jpg" && len(entry.Drama.VidList) == 0 {
			recovered++
		}
	}
	if recovered != 8 || pending != 2 {
		t.Fatalf("fallback did not preserve the unattempted cards: recovered=%d pending=%d", recovered, pending)
	}
}

func TestCloudSnapshotClearsDeletedHistoryButKeepsFavoriteAndLike(t *testing.T) {
	s, err := newLibraryStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	s.data.Entries = []LibraryEntry{{
		Drama:        Drama{SeriesID: fixtureSeries, Title: "已删除历史但仍收藏"},
		Episode:      8,
		VideoID:      fixtureVideo,
		Position:     12,
		Duration:     90,
		LastPlayedAt: 1700000000000,
		FavoriteAt:   1700000000000,
		LikedAt:      1700000000000,
		LikedVideos:  []LikedVideo{{VideoID: fixtureVideo, Episode: 8, LikedAt: 1700000000000}},
	}}
	snapshot := cloudLibrarySnapshot{
		Entries: []LibraryEntry{{
			Drama:      Drama{SeriesID: fixtureSeries, Title: "已删除历史但仍收藏"},
			FavoriteAt: 1700000001000,
		}},
		HistoryIDs:  map[string]bool{},
		FavoriteIDs: map[string]bool{fixtureSeries: true},
	}
	if err := s.mergeCloudSnapshot(snapshot, 0); err != nil {
		t.Fatal(err)
	}
	d := s.snapshot()
	if len(d.Entries) != 1 {
		t.Fatalf("favorite entry was removed: %+v", d.Entries)
	}
	e := d.Entries[0]
	if e.LastPlayedAt != 0 || e.Episode != 0 || e.VideoID != "" || e.Position != 0 || e.Duration != 0 {
		t.Fatalf("deleted history remained: %+v", e)
	}
	if e.FavoriteAt != 1700000001000 || e.LikedAt == 0 || len(e.LikedVideos) != 1 {
		t.Fatalf("favorite or like was damaged: %+v", e)
	}
}

func TestCloudSnapshotClearsDeletedHistoryWithoutFavorite(t *testing.T) {
	s, err := newLibraryStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	s.data.Entries = []LibraryEntry{{
		Drama:        Drama{SeriesID: fixtureSeries, Title: "云端已删除"},
		Episode:      2,
		LastPlayedAt: 1700000000000,
	}}
	if err := s.mergeCloudSnapshot(cloudLibrarySnapshot{
		Entries:     nil,
		HistoryIDs:  map[string]bool{},
		FavoriteIDs: map[string]bool{},
	}, 0); err != nil {
		t.Fatal(err)
	}
	if got := len(s.snapshot().Entries); got != 0 {
		t.Fatalf("deleted history still visible: %d", got)
	}
}

func TestCloudFavoriteOnlySnapshotPreservesLocalHistory(t *testing.T) {
	calledProgress := false
	c, close := listFixtureClient(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/reading/bookapi/read_history/list/v":
			ioJSON(w, `{"code":0,"data":{"data_list":[],"has_more":false}}`)
		case "/reading/bookapi/bookshelf/video/list/v":
			ioJSON(w, `{"code":0,"data":{"video_shelf_info":[{"series_id":"7690163276214176792","collect_time":1700000000}]}}`)
		case "/novel/player/multi_video_detail/preload/v1":
			ioJSON(w, `{"code":0,"data":{}}`)
		case "/reading/bookapi/read_progress/get/v":
			calledProgress = true
			ioJSON(w, `{"code":0,"video_data":[{"series_id":"7690163276214176792","episode_count":99,"vid_index":9,"last_watch_time":1800000000}]}`)
		default:
			t.Error("unexpected cloud request")
		}
	})
	defer close()
	local := LibraryData{Entries: []LibraryEntry{{
		Drama:        Drama{SeriesID: fixtureSeries, Title: "收藏旧历史"},
		Episode:      4,
		LastPlayedAt: 1700000000000,
	}}}
	snapshot, err := c.pullLibrary(context.Background(), "123456789", local, nil)
	if err != nil {
		t.Fatal(err)
	}
	if !calledProgress || snapshot.HistoryIDs[fixtureSeries] || !snapshot.FavoriteIDs[fixtureSeries] {
		t.Fatalf("membership/progress split failed: %+v called=%t", snapshot, calledProgress)
	}
	s, err := newLibraryStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	s.data = local
	if err := s.mergeCloudSnapshot(snapshot, 0); err != nil {
		t.Fatal(err)
	}
	e := s.snapshot().Entries
	if len(e) != 1 || e[0].LastPlayedAt == 0 || e[0].Episode != 4 || e[0].FavoriteAt == 0 {
		t.Fatalf("transient favorite-only snapshot erased local history: %+v", e)
	}
}

func TestCloudEmptySnapshotKeepsPendingLocalProgress(t *testing.T) {
	s, err := newLibraryStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	s.data.OwnerID = "123456789"
	drama := Drama{SeriesID: fixtureSeries, Title: "待上传进度"}
	if _, err := s.apply(LibraryChange{Action: "progress", Drama: drama, Episode: 3, VideoID: fixtureVideo, Position: 15, Duration: 90}); err != nil {
		t.Fatal(err)
	}
	if err := s.mergeCloudSnapshot(cloudLibrarySnapshot{
		HistoryIDs:  map[string]bool{},
		FavoriteIDs: map[string]bool{},
	}, 0); err != nil {
		t.Fatal(err)
	}
	d := s.snapshot()
	if len(d.Entries) != 1 || d.Entries[0].Episode != 3 || d.Entries[0].LastPlayedAt == 0 || len(d.Cloud.Pending) != 1 {
		t.Fatalf("pending progress was erased: %+v", d)
	}
}

func TestCloudAcknowledgedUploadNeedsReadbackAndRetriesWithoutLosingPlayback(t *testing.T) {
	var uploads atomic.Int32
	var visible atomic.Bool
	var historyRow atomic.Value
	m := loggedFixture(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/reading/bookapi/read_history/list/v":
			rows := []any{}
			if visible.Load() {
				rows = append(rows, historyRow.Load())
			}
			writeJSON(w, 200, map[string]any{"code": 0, "data": map[string]any{"data_list": rows, "has_more": false}})
		case "/reading/bookapi/bookshelf/video/list/v":
			ioJSON(w, `{"code":0,"data":{"video_shelf_info":[]}}`)
		case "/reading/bookapi/read_progress/get/v":
			ioJSON(w, `{"code":0,"video_data":[]}`)
		case "/reading/bookapi/read_history/update/v":
			uploads.Add(1)
			var body map[string]any
			dec := json.NewDecoder(r.Body)
			dec.UseNumber()
			if err := dec.Decode(&body); err != nil {
				t.Error(err)
				return
			}
			row := body["update_datas"].([]any)[0].(map[string]any)
			row["book_name"] = "刚看过的剧"
			historyRow.Store(row)
			ioJSON(w, `{"code":0}`)
		case "/reading/bookapi/read_progress/upload/v":
			uploads.Add(1)
			ioJSON(w, `{"code":0}`)
		default:
			t.Errorf("unexpected cloud route: %s", r.URL.Path)
		}
	})
	owner := m.status().Profile.UID
	if _, err := m.changeLibrary(LibraryChange{OwnerID: &owner, Action: "progress", Drama: Drama{SeriesID: fixtureSeries, Title: "刚看过的剧"}, Episode: 3, VideoID: fixtureVideo, Position: 15, Duration: 90}); err != nil {
		t.Fatal(err)
	}
	for round := 0; round < 3; round++ {
		m.synchronize(context.Background())
		snapshot, status := m.librarySnapshot(), m.status().Sync
		if len(snapshot.Entries) != 1 || snapshot.Entries[0].Episode != 3 || snapshot.Entries[0].Position != 15 ||
			snapshot.Entries[0].LastPlayedAt == 0 || status.Pending != 1 || status.AwaitingConfirmation != 1 || snapshot.Cloud.Pending[0].AcceptedAt <= 0 || status.Error != "" {
			t.Fatalf("round %d unconfirmed progress was lost or falsely acknowledged: status=%+v", round, status)
		}
	}
	if uploads.Load() != 2 {
		t.Fatalf("confirmation wait repeated uploads: %d", uploads.Load())
	}
	reloaded, err := newAccountManager(m.dir, m.guest, nil)
	if err != nil || reloaded.status().Sync.Pending != 1 {
		t.Fatal("accepted but unconfirmed progress not persisted", err)
	}
	seq := m.librarySnapshot().Cloud.Pending[0].Sequence
	if _, err := m.store.recordCloudProgressAttempt(seq, time.Now().Add(-cloudProgressConfirmDelay-time.Second).UnixMilli(), true); err != nil {
		t.Fatal(err)
	}
	m.synchronize(context.Background())
	if uploads.Load() != 4 || m.status().Sync.Pending != 1 {
		t.Fatal("older unconfirmed write should get one throttled retry")
	}
	visible.Store(true)
	m.synchronize(context.Background())
	if uploads.Load() != 4 || m.status().Sync.Pending != 0 || m.status().Sync.Error != "" || m.librarySnapshot().Entries[0].Position != 15 {
		t.Fatal("real history readback did not confirm the exact progress")
	}
}

func TestCloudReadbackDoesNotTrustLocalFallbackOrSummaryAndKeepsNewerRemote(t *testing.T) {
	s, _ := newLibraryStore(t.TempDir())
	s.data.OwnerID = "123456789"
	d := Drama{SeriesID: fixtureSeries, Title: "test"}
	if _, err := s.apply(LibraryChange{Action: "progress", Drama: d, Episode: 2, VideoID: fixtureVideo, Position: 18, Duration: 90}); err != nil {
		t.Fatal(err)
	}
	op := s.snapshot().Cloud.Pending[0]
	if _, err := s.recordCloudProgressAttempt(op.Sequence, time.Now().UnixMilli(), true); err != nil {
		t.Fatal(err)
	}
	local := op.Entry
	summary := local
	summary.LastPlayedAt += 5000 // summary timestamp alone is not position readback
	stale := local
	stale.LastPlayedAt -= 5000
	stale.Position = 3
	snap := cloudLibrarySnapshot{Entries: []LibraryEntry{summary}, HistoryIDs: map[string]bool{fixtureSeries: true}, HistoryProgress: map[string]LibraryEntry{fixtureSeries: stale}, CompletenessKnown: true, HistoryComplete: true}
	if err := s.mergeCloudSnapshot(snap, 0); err != nil {
		t.Fatal(err)
	}
	if len(s.snapshot().Cloud.Pending) != 1 || s.snapshot().Entries[0].Position != 18 {
		t.Fatal("stale history or summary falsely confirmed position")
	}
	delete(snap.HistoryProgress, fixtureSeries) // local fallback is not observation
	if err := s.mergeCloudSnapshot(snap, 0); err != nil {
		t.Fatal(err)
	}
	if len(s.snapshot().Cloud.Pending) != 1 {
		t.Fatal("local fallback falsely confirmed position")
	}
	newer := local
	newer.LastPlayedAt += 5000
	newer.Position = 27
	snap.Entries = []LibraryEntry{newer}
	snap.HistoryProgress[fixtureSeries] = newer
	if err := s.mergeCloudSnapshot(snap, 0); err != nil {
		t.Fatal(err)
	}
	if len(s.snapshot().Cloud.Pending) != 0 || s.snapshot().Entries[0].Position != 27 {
		t.Fatal("newer authoritative cloud history should win")
	}
}

func TestLocalHistoryRemovalCancelsUnconfirmedProgressWithoutCloudDelete(t *testing.T) {
	s, _ := newLibraryStore(t.TempDir())
	s.data.OwnerID = "123456789"
	if _, err := s.apply(LibraryChange{Action: "progress", Drama: Drama{SeriesID: fixtureSeries, Title: "test"}, Episode: 2, VideoID: fixtureVideo, Position: 18}); err != nil {
		t.Fatal(err)
	}
	op := s.snapshot().Cloud.Pending[0]
	if _, err := s.recordCloudProgressAttempt(op.Sequence, time.Now().UnixMilli(), true); err != nil {
		t.Fatal(err)
	}
	if _, err := s.apply(LibraryChange{Action: "remove", Kind: "history", SeriesID: fixtureSeries}); err != nil {
		t.Fatal(err)
	}
	d := s.snapshot()
	if len(d.Cloud.Pending) != 0 || d.Cloud.Hidden["history:"+fixtureSeries] == 0 {
		t.Fatal("local removal queued a cloud mutation or lost local exclusion")
	}
}

func TestCloudUnavailableMetadataDoesNotBlockMembershipOrUpload(t *testing.T) {
	const unavailable = "7690163276214176794"
	var uploads atomic.Int32
	m := loggedFixture(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/reading/bookapi/read_history/list/v":
			ioJSON(w, `{"code":0,"data":{"data_list":[{"book_id_str":"7690163276214176792","book_name":"已有历史","vid_index":1,"read_timestamp_ms":1700000000000}],"has_more":false}}`)
		case "/reading/bookapi/bookshelf/video/list/v":
			ioJSON(w, `{"code":0,"data":{"video_shelf_info":[{"series_id":"7690163276214176794","collect_time":1700000000}]}}`)
		case "/novel/player/multi_video_detail/preload/v1":
			ioJSON(w, `{"code":101000}`)
		case "/reading/bookapi/read_progress/get/v":
			ioJSON(w, `{"code":0,"video_data":[]}`)
		case "/reading/bookapi/read_history/update/v", "/reading/bookapi/read_progress/upload/v":
			uploads.Add(1)
			ioJSON(w, `{"code":0}`)
		default:
			t.Error("unexpected cloud route")
		}
	})
	m.synchronize(context.Background())
	var history LibraryEntry
	found := false
	for _, e := range m.librarySnapshot().Entries {
		if e.Drama.SeriesID == unavailable {
			found = e.FavoriteAt > 0 && e.Drama.MetadataPending && e.Drama.Title != ""
		}
		if e.Drama.SeriesID == fixtureSeries {
			history = e
		}
	}
	if !found || m.status().Sync.Error != "" {
		t.Fatal("missing metadata blocked complete membership sync")
	}
	owner := m.status().Profile.UID
	if _, err := m.changeLibrary(LibraryChange{OwnerID: &owner, Action: "progress", Drama: history.Drama, Episode: 2, VideoID: fixtureVideo, Position: 10, Duration: 90}); err != nil {
		t.Fatal(err)
	}
	m.synchronize(context.Background())
	if uploads.Load() != 2 || m.status().Sync.Pending != 1 || m.librarySnapshot().Cloud.Pending[0].AcceptedAt <= 0 || m.status().Sync.Error != "" {
		t.Fatal("metadata failure blocked playback upload")
	}
}

func TestCloudMetadataInvalidItemsDoNotDiscardValidCards(t *testing.T) {
	const invalid = "7690163276214176794"
	for _, bad := range []struct{ name, data string }{
		{"missing_id", `{"series_title":"不可用资料"}`},
		{"zero_id", `{"series_id_str":"0","series_title":"不可用资料"}`},
		{"mismatched_id", `{"series_id":"7690163276214176795","series_title":"错误资料"}`},
		{"missing_title", `{"series_id_str":"7690163276214176794"}`},
		{"empty", `{}`},
		{"malformed", `[]`},
	} {
		t.Run(bad.name, func(t *testing.T) {
			c, close := listFixtureClient(func(w http.ResponseWriter, r *http.Request) {
				ioJSON(w, fmt.Sprintf(`{"code":0,"data":{"7690163276214176794":{"video_data":%s},"7690163276214176792":{"video_data":{"series_id_str":"7690163276214176792","series_title":"正常资料"}}}}`, bad.data))
			})
			defer close()
			// A bad first item must neither poison its card nor discard later cards.
			cards, err := c.libraryMetadata(context.Background(), []string{invalid, fixtureSeries})
			if err != nil || len(cards) != 1 || cards[fixtureSeries].Title != "正常资料" {
				t.Fatalf("invalid item blocked valid metadata: cards=%v err=%v", cards, err)
			}
			if _, accepted := cards[invalid]; accepted {
				t.Fatal("invalid metadata accepted")
			}
		})
	}
}

func TestCloudMetadataIdentityFailuresDoNotBlockSync(t *testing.T) {
	const good = "7690163276214176794"
	const unavailable = "7690163276214176795"
	for _, bad := range []struct{ name, data string }{
		{"missing_id", `{"series_title":"异常资料","series_cover":"https://example.com/wrong.jpg"}`},
		{"mismatched_id", `{"series_id_str":"7690163276214176792","series_title":"错误资料","series_cover":"https://example.com/wrong.jpg"}`},
	} {
		for _, saved := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s/saved=%t", bad.name, saved), func(t *testing.T) {
				var recovered atomic.Bool
				var uploads atomic.Int32
				m := loggedFixture(t, func(w http.ResponseWriter, r *http.Request) {
					switch r.URL.Path {
					case "/reading/bookapi/read_history/list/v":
						ioJSON(w, `{"code":0,"data":{"data_list":[{"book_id_str":"7690163276214176792","book_name":"已有历史","vid_index":1,"read_timestamp_ms":1700000000000}],"has_more":false}}`)
					case "/reading/bookapi/bookshelf/video/list/v":
						ioJSON(w, `{"code":0,"data":{"video_shelf_info":[{"series_id":"7690163276214176795","collect_time":1700000000},{"series_id":"7690163276214176794","collect_time":1700000000}]}}`)
					case "/novel/player/multi_video_detail/preload/v1":
						data := bad.data
						if recovered.Load() {
							data = `{"series_id_str":"7690163276214176795","series_title":"恢复后的资料","series_cover":"https://example.com/recovered.jpg"}`
						}
						ioJSON(w, fmt.Sprintf(`{"code":0,"data":{"7690163276214176795":{"video_data":%s},"7690163276214176794":{"video_data":{"series_id_str":"7690163276214176794","series_title":"正常收藏"}}}}`, data))
					case "/reading/bookapi/read_progress/get/v":
						ioJSON(w, `{"code":0,"video_data":[]}`)
					case "/reading/bookapi/read_history/update/v", "/reading/bookapi/read_progress/upload/v", "/reading/bookapi/bookshelf/video/update/v":
						uploads.Add(1)
						ioJSON(w, `{"code":0}`)
					default:
						t.Error("unexpected cloud route")
					}
				})
				owner, yes := m.status().Profile.UID, true
				if saved {
					drama := Drama{SeriesID: unavailable, Title: "已保存资料", Cover: "https://example.com/saved.jpg", MetadataPending: true}
					if _, err := m.changeLibrary(LibraryChange{OwnerID: &owner, Action: "favorite", Drama: drama, Value: &yes}); err != nil {
						t.Fatal(err)
					}
				}
				m.synchronize(context.Background())
				entries := map[string]LibraryEntry{}
				for _, entry := range m.librarySnapshot().Entries {
					entries[entry.Drama.SeriesID] = entry
				}
				status := m.status().Sync
				if len(entries) != 3 || status.Error != "" || status.LastSync == 0 || status.Pending != 0 {
					t.Fatalf("bad metadata blocked synchronization: entries=%d status=%+v", len(entries), status)
				}
				if entries[fixtureSeries].LastPlayedAt == 0 || entries[good].FavoriteAt == 0 || entries[good].Drama.Title != "正常收藏" || entries[good].Drama.MetadataPending {
					t.Fatal("valid history or favorite was lost")
				}
				card := entries[unavailable]
				if card.FavoriteAt == 0 || !card.Drama.MetadataPending {
					t.Fatal("invalid metadata removed authoritative favorite")
				}
				if saved {
					if card.Drama.Title != "已保存资料" || card.Drama.Cover != "https://example.com/saved.jpg" {
						t.Fatal("invalid metadata replaced saved card")
					}
				} else if card.Drama.Title != "剧集信息暂未加载" || card.Drama.Cover != "" {
					t.Fatal("invalid metadata entered placeholder")
				}
				baseline := uploads.Load()
				if _, err := m.changeLibrary(LibraryChange{OwnerID: &owner, Action: "progress", Drama: entries[fixtureSeries].Drama, Episode: 2, VideoID: fixtureVideo, Position: 10, Duration: 90}); err != nil {
					t.Fatal(err)
				}
				if _, err := m.changeLibrary(LibraryChange{OwnerID: &owner, Action: "favorite", Drama: entries[good].Drama, Value: &yes}); err != nil {
					t.Fatal(err)
				}
				m.synchronize(context.Background())
				if uploads.Load()-baseline != 3 || m.status().Sync.Pending != 1 || m.librarySnapshot().Cloud.Pending[0].Kind != "progress" || m.librarySnapshot().Cloud.Pending[0].AcceptedAt <= 0 || m.status().Sync.Error != "" {
					t.Fatal("invalid metadata blocked progress or favorite upload")
				}
				recovered.Store(true)
				m.synchronize(context.Background())
				final := m.librarySnapshot()
				if len(final.Entries) != 3 {
					t.Fatal("metadata recovery lost records")
				}
				for _, entry := range final.Entries {
					if entry.Drama.SeriesID == unavailable && (entry.Drama.MetadataPending || entry.Drama.Title != "恢复后的资料" || entry.Drama.Cover != "https://example.com/recovered.jpg" || entry.FavoriteAt == 0) {
						t.Fatal("later valid metadata did not recover favorite")
					}
					if entry.Drama.SeriesID == fixtureSeries && (entry.Episode != 2 || entry.Position != 10) {
						t.Fatal("older cloud progress replaced local progress")
					}
				}
				if m.status().Sync.Error != "" {
					t.Fatal("metadata recovery failed")
				}
			})
		}
	}
}

const fixtureSeries = "7690163276214176792"
const fixtureVideo = "7690163276214176793"

func loggedFixture(t *testing.T, h http.HandlerFunc) *accountManager {
	t.Helper()
	m := fixtureAccount(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/reading/ugc/action/mget/v" {
			ioJSON(w, `{"code":0,"data":{"mixed_data_list":null,"has_more":false}}`)
			return
		}
		if strings.HasPrefix(r.URL.Path, "/passport/") || r.URL.Path == "/service/2/device_register/" {
			accountFixtureResponse(w, r.URL.Path, false)
			return
		}
		h(w, r)
	})
	if err := m.sendCode(context.Background(), "13800000000"); err != nil {
		t.Fatal(err)
	}
	if err := m.loginSMS(context.Background(), "13800000000", "123456"); err != nil {
		t.Fatal(err)
	}
	return m
}

func TestCloudPullAndPushWireShapes(t *testing.T) {
	var historyUpdates, progressUpdates, favoriteUpdates atomic.Int32
	m := loggedFixture(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Tt-Token") == "" {
			t.Error("missing session token")
		}
		switch r.URL.Path {
		case "/reading/bookapi/read_history/list/v":
			if r.URL.Query().Get("book_type") != "2" {
				t.Error("history book type")
			}
			ioJSON(w, `{"code":0,"data":{"data_list":[{"book_id_str":"7690163276214176792","book_name":"云端剧","vid":"7690163276214176793","vid_index":7,"current_play_position":12500,"read_timestamp_ms":1700000000000,"episode_cnt":80}],"has_more":false}}`)
		case "/reading/bookapi/bookshelf/video/list/v":
			ioJSON(w, `{"code":0,"data":{"video_shelf_info":[{"series_id":"7690163276214176792"}]}}`)
		case "/reading/bookapi/read_progress/get/v":
			var body map[string]any
			d := json.NewDecoder(r.Body)
			d.UseNumber()
			_ = d.Decode(&body)
			ids := body["book_ids"].(map[string]any)["2"].([]any)
			if len(ids) != 1 || asString(ids[0]) != fixtureSeries {
				t.Error("numeric ID lost precision")
			}
			ioJSON(w, `{"code":0,"video_data":[{"series_id":"7690163276214176792","vid_index":7,"episode_count":80,"last_watch_time":1700000000}]}`)
		case "/reading/bookapi/read_history/update/v", "/reading/bookapi/read_progress/upload/v", "/reading/bookapi/bookshelf/video/update/v":
			var body map[string]any
			d := json.NewDecoder(r.Body)
			d.UseNumber()
			_ = d.Decode(&body)
			if rows, ok := body["update_datas"].([]any); ok {
				historyUpdates.Add(1)
				row := rows[0].(map[string]any)
				for _, key := range []string{"user_digg", "meet_guide_comment_tag", "user_playlet_comment_flag"} {
					if _, ok := row[key].(bool); !ok {
						t.Errorf("%s must be boolean", key)
					}
				}
				if _, ok := row["is_multi_season"].(json.Number); !ok {
					t.Error("is_multi_season must be integer")
				}
				if asString(row["book_id"]) != fixtureSeries || asString(row["vid"]) != fixtureVideo || asInt(row["vid_index"]) != 8 || asInt(row["current_play_position"]) != 15250 {
					t.Error("history upload ID/index/ms mismatch")
				}
			} else if rows, ok := body["books"].([]any); ok {
				progressUpdates.Add(1)
				row := rows[0].(map[string]any)
				if _, ok := row["check_timestamp"].(bool); !ok {
					t.Error("check_timestamp must be boolean")
				}
				if asString(row["book_id"]) != fixtureSeries || asString(row["item_id"]) != fixtureVideo || asInt(row["current_play_time"]) != 15250 {
					t.Error("progress upload mismatch")
				}
			} else {
				favoriteUpdates.Add(1)
				row := body["update_bookshelf_video_list"].([]any)[0].(map[string]any)
				if asString(row["book_id"]) != fixtureSeries || asInt(row["video_shelf_operate_type"]) != 1 {
					t.Error("favorite cancellation mismatch")
				}
			}
			ioJSON(w, `{"code":0}`)
		default:
			t.Errorf("unexpected path %s", r.URL.Path)
		}
	})
	m.synchronize(context.Background())
	d := m.librarySnapshot()
	if len(d.Entries) != 1 || d.Entries[0].Episode != 7 || d.Entries[0].Position != 12.5 || d.Entries[0].FavoriteAt == 0 || m.status().Sync.LastSync == 0 {
		t.Fatalf("pull failed: %+v", d)
	}
	owner := m.status().Profile.UID
	if _, err := m.changeLibrary(LibraryChange{OwnerID: &owner, Action: "progress", Drama: d.Entries[0].Drama, Episode: 8, VideoID: fixtureVideo, Position: 15.25, Duration: 90}); err != nil {
		t.Fatal(err)
	}
	no := false
	if _, err := m.changeLibrary(LibraryChange{OwnerID: &owner, Action: "favorite", Drama: d.Entries[0].Drama, Value: &no}); err != nil {
		t.Fatal(err)
	}
	m.synchronize(context.Background())
	d = m.librarySnapshot()
	if d.Entries[0].Episode != 8 || d.Entries[0].FavoriteAt != 0 || len(d.Cloud.Pending) != 1 || d.Cloud.Pending[0].Kind != "progress" || d.Cloud.Pending[0].AcceptedAt <= 0 {
		t.Fatalf("local upload reverted: %+v", d)
	}
	if historyUpdates.Load() != 1 || progressUpdates.Load() != 1 || favoriteUpdates.Load() != 1 {
		t.Fatal("not all mutations acknowledged")
	}
	reloaded, err := newAccountManager(m.dir, m.guest, nil)
	if err != nil || reloaded.status().Sync.LastSync != m.status().Sync.LastSync {
		t.Fatal("last sync not restored")
	}
}

func TestCloudMalformedSnapshotCannotEraseFavoritesOrAck(t *testing.T) {
	m := loggedFixture(t, func(w http.ResponseWriter, r *http.Request) {
		if strings.Contains(r.URL.Path, "read_history/list") {
			ioJSON(w, `{"code":0,"data":{"data_list":[],"has_more":false}}`)
		} else {
			ioJSON(w, `{"code":0,"data":{}}`)
		}
	})
	owner := m.status().Profile.UID
	yes := true
	_, _ = m.changeLibrary(LibraryChange{OwnerID: &owner, Action: "favorite", Drama: Drama{SeriesID: fixtureSeries, Title: "收藏"}, Value: &yes})
	m.synchronize(context.Background())
	d := m.librarySnapshot()
	if d.Entries[0].FavoriteAt == 0 || len(d.Cloud.Pending) != 1 || m.status().Sync.LastSync != 0 || m.status().Sync.Error == "" {
		t.Fatal("partial snapshot caused false success/data loss")
	}
}

func TestCloudRemoteNewerProgressSupersedesOnlyStaleMutation(t *testing.T) {
	s, _ := newLibraryStore(t.TempDir())
	s.data.OwnerID = "123456789"
	drama := Drama{SeriesID: fixtureSeries, Title: "进度冲突"}
	yes := true
	_, _ = s.apply(LibraryChange{Action: "progress", Drama: drama, Episode: 2, VideoID: fixtureVideo, Position: 30})
	_, _ = s.apply(LibraryChange{Action: "favorite", Drama: drama, Value: &yes})
	stamp := s.snapshot().Entries[0].LastPlayedAt
	if err := s.mergeCloud([]LibraryEntry{{Drama: drama, Episode: 5, Position: 10, LastPlayedAt: stamp + 1000}}, 0); err != nil {
		t.Fatal(err)
	}
	d := s.snapshot()
	if d.Entries[0].Episode != 5 || len(d.Cloud.Pending) != 1 || d.Cloud.Pending[0].Kind != "favorite" || d.Entries[0].FavoriteAt == 0 {
		t.Fatal("conflict reconciliation damaged other changes")
	}
	// A new save created during a pull must survive an older remote snapshot.
	_, _ = s.apply(LibraryChange{Action: "progress", Drama: drama, Episode: 6, VideoID: fixtureVideo, Position: 8})
	if err := s.mergeCloud([]LibraryEntry{{Drama: drama, Episode: 4, LastPlayedAt: stamp - 1}}, 0); err != nil {
		t.Fatal(err)
	}
	if s.snapshot().Entries[0].Episode != 6 || len(s.snapshot().Cloud.Pending) != 2 {
		t.Fatal("older snapshot replaced fresh local save")
	}
}

func TestCloudLogoutDuringPullDoesNotRestoreAccount(t *testing.T) {
	entered := make(chan struct{})
	m := loggedFixture(t, func(w http.ResponseWriter, r *http.Request) {
		close(entered)
		<-r.Context().Done()
	})
	done := make(chan struct{})
	go func() { defer close(done); m.synchronize(context.Background()) }()
	<-entered
	if err := m.logout(); err != nil {
		t.Fatal(err)
	}
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("logout did not cancel sync")
	}
	if m.status().LoggedIn || m.librarySnapshot().OwnerID != "" || m.status().Sync.State != "local" {
		t.Fatal("late sync restored account")
	}
}

func TestCloudPersistenceFailureKeepsQueueAndLocalState(t *testing.T) {
	s, _ := newLibraryStore(t.TempDir())
	s.data.OwnerID = "123456789"
	yes := true
	_, _ = s.apply(LibraryChange{Action: "favorite", Drama: Drama{SeriesID: fixtureSeries, Title: "持久化"}, Value: &yes})
	before := s.snapshot()
	blocker := filepath.Join(filepath.Dir(s.path), "not-a-directory")
	if err := os.WriteFile(blocker, []byte("block"), 0600); err != nil {
		t.Fatal(err)
	}
	s.path = filepath.Join(blocker, "library.json")
	if err := s.ackCloud(before.Cloud.Pending[0].Sequence); err == nil {
		t.Fatal("ack persistence failure ignored")
	}
	if err := s.markCloudSynced(1); err == nil {
		t.Fatal("sync persistence failure ignored")
	}
	if len(s.snapshot().Cloud.Pending) != 1 || s.snapshot().Cloud.LastSync != 0 {
		t.Fatal("memory published failed write")
	}
}

func TestCloudNestedErrorIsNotAcknowledged(t *testing.T) {
	remote := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { ioJSON(w, `{"code":0,"data":{"error_code":401}}`) }))
	defer remote.Close()
	c := newPassportClient(accountSession{DeviceID: "123", InstallID: "456"})
	c.base = remote.URL
	c.http = remote.Client()
	if _, err := c.cloudJSON(context.Background(), "/update", http.MethodPost, nil, map[string]any{}); err == nil {
		t.Fatal("nested failure accepted")
	}
}

func TestAccountRejectsReboundHostname(t *testing.T) {
	r := httptest.NewRequest(http.MethodPost, "http://rebound.example:8797/api/v1/account/login", nil)
	r.RemoteAddr = "127.0.0.1:4000"
	r.Header.Set("Origin", "http://rebound.example:8797")
	if privateLocalRequest(r) {
		t.Fatal("non-loopback Host accepted")
	}
}

func TestExpiredCloudSessionCannotMergeOrUpload(t *testing.T) {
	for _, payload := range []string{`{"code":401,"data":{}}`, `{"code":0,"data":{"error_code":401}}`, `{"code":0,"data":{}}`} {
		t.Run(payload, func(t *testing.T) {
			var calls atomic.Int32
			m := loggedFixture(t, func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				if r.URL.Path != "/reading/bookapi/read_history/list/v" {
					t.Errorf("continued after failed cloud read: %s", r.URL.Path)
				}
				ioJSON(w, payload)
			})
			owner, yes := m.status().Profile.UID, true
			_, err := m.changeLibrary(LibraryChange{OwnerID: &owner, Action: "favorite", Drama: Drama{SeriesID: fixtureSeries, Title: "保留的收藏"}, Value: &yes})
			if err != nil {
				t.Fatal(err)
			}
			m.synchronize(context.Background())
			d := m.librarySnapshot()
			if calls.Load() != 1 || len(d.Entries) != 1 || d.Entries[0].FavoriteAt == 0 || len(d.Cloud.Pending) != 1 || m.status().Sync.LastSync != 0 || m.status().Sync.Error == "" || !m.status().LoggedIn {
				t.Fatal("failed session merged/acknowledged data or undid login")
			}
		})
	}
}

func TestCloudLocalAccountMismatchAndMissingCredentialsStopBeforeNetwork(t *testing.T) {
	for _, mismatch := range []bool{false, true} {
		m := loggedFixture(t, func(w http.ResponseWriter, r *http.Request) { t.Error("invalid local account made network request") })
		m.mu.Lock()
		if mismatch {
			m.disk.Profile.UID = "987654321"
		} else {
			m.disk.Session.Token = ""
			m.disk.Session.Cookies = map[string]string{}
		}
		m.mu.Unlock()
		m.synchronize(context.Background())
		if m.status().Sync.Error == "" || m.status().Sync.LastSync != 0 {
			t.Fatal("invalid local identity accepted")
		}
	}
}

func TestCloudOldProgressReceiptCannotAcknowledgeReplacement(t *testing.T) {
	s, _ := newLibraryStore(t.TempDir())
	s.data.OwnerID = "123456789"
	d := Drama{SeriesID: fixtureSeries, Title: "test"}
	if _, err := s.apply(LibraryChange{Action: "progress", Drama: d, Episode: 2, VideoID: fixtureVideo, Position: 18}); err != nil {
		t.Fatal(err)
	}
	old := s.snapshot().Cloud.Pending[0]
	if _, err := s.apply(LibraryChange{Action: "progress", Drama: d, Episode: 3, VideoID: fixtureVideo, Position: 20}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.recordCloudProgressAttempt(old.Sequence, time.Now().UnixMilli(), true); err != nil {
		t.Fatal(err)
	}
	current := s.snapshot().Cloud.Pending[0]
	if current.Sequence == old.Sequence || current.AcceptedAt != 0 || current.Entry.Episode != 3 {
		t.Fatal("obsolete receipt changed fresh progress")
	}
}

func TestCloudAcceptedProgressRetryBudgetDoesNotDelayFreshWrites(t *testing.T) {
	s, _ := newLibraryStore(t.TempDir())
	s.data.OwnerID = "123456789"
	for i := 0; i < cloudProgressRetryBudget+2; i++ {
		d := Drama{SeriesID: fmt.Sprintf("100000%03d", i+1), Title: "test"}
		if _, err := s.apply(LibraryChange{Action: "progress", Drama: d, Episode: 1, VideoID: fixtureVideo, Position: 18}); err != nil {
			t.Fatal(err)
		}
		ops := s.snapshot().Cloud.Pending
		op := ops[len(ops)-1]
		if _, err := s.recordCloudProgressAttempt(op.Sequence, time.Now().Add(-cloudProgressConfirmDelay-time.Second).UnixMilli(), true); err != nil {
			t.Fatal(err)
		}
	}
	yes := true
	if _, err := s.apply(LibraryChange{Action: "favorite", Drama: Drama{SeriesID: "200000001", Title: "fresh"}, Value: &yes}); err != nil {
		t.Fatal(err)
	}
	var requests []string
	c, closeClient := listFixtureClient(func(w http.ResponseWriter, r *http.Request) {
		requests = append(requests, r.URL.Path)
		ioJSON(w, `{"code":0}`)
	})
	defer closeClient()
	m := &accountManager{store: s}
	if err := m.flushCloud(context.Background(), 0, s, c); err != nil {
		t.Fatal(err)
	}
	if len(requests) != 1+2*cloudProgressRetryBudget || requests[0] != "/reading/bookapi/bookshelf/video/update/v" || len(s.snapshot().Cloud.Pending) != cloudProgressRetryBudget+2 {
		t.Fatalf("fresh write blocked or retry limit exceeded: calls=%d pending=%d", len(requests), len(s.snapshot().Cloud.Pending))
	}
}
