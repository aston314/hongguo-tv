package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"testing"
)

const followFixtureID = "7690163276214176792"
const followFixtureDirect = `{"video":{"video_id":"7690163276214176792","common":{"title":"追更剧","cover":"https://example.test/a.jpg"},"expand":{"episode_cnt":12,"latest_watched_vid_index":4,"has_watched_latest_episode":false,"show_update_frequency":"每日更新"}}}`

func TestFollowUpdatesUsesPhoneCursorAndDirectAlbumShape(t *testing.T) {
	calls := 0
	c, close := listFixtureClient(func(w http.ResponseWriter, r *http.Request) {
		calls++
		q := r.URL.Query()
		if r.URL.Path != followReadPath || q.Get("action_channel") != "9" || q.Get("count") != "20" || q.Get("tab_type") != "" || r.Header.Get("X-Reading-Request") == "" {
			t.Error("wrong read protocol")
		}
		if calls == 1 {
			if q.Get("cursor_str") != "0" {
				t.Error("initial cursor")
			}
			ioJSON(w, `{"code":0,"data":{"mix_data":[`+followFixtureDirect+`,{"album":{"album_id":"7650476176527343678","album_name":"合集","album_video_list":[{"video_id":"12345678","expand":{"series_id":"7690163276214176793"}}]}}],"comment_list_info":{"cursor":"next","has_more":true}}}`)
		} else {
			if q.Get("cursor_str") != "next" {
				t.Error("cursor not preserved")
			}
			ioJSON(w, `{"code":0,"data":{"mix_data":[],"comment_list_info":{"cursor":"next","has_more":true}}}`)
		}
	})
	defer close()
	first, e := c.FollowUpdates(context.Background(), nil)
	if e != nil || !first.HasMore || first.NextCursor != "next" || len(first.Items) != 2 {
		t.Fatal(first, e)
	}
	item := first.Items[0]
	if item.SeriesID != followFixtureID || item.EpisodeCount != 12 || item.LatestWatchedEpisode != 4 || item.ShowUpdateFrequency != "每日更新" || !item.Followed {
		t.Fatal(item)
	}
	child := first.Items[1]
	if child.SeriesID != "7690163276214176793" || child.FollowAlbumID != "7650476176527343678" || child.FollowingUpdate || !child.MetadataPending {
		t.Fatal(child)
	}
	if _, e = c.FollowUpdates(context.Background(), url.Values{"cursor": {"next"}}); e == nil {
		t.Fatal("stalled cursor treated as empty result")
	}
}

func TestFollowWritesRealActions(t *testing.T) {
	for _, enabled := range []bool{true, false} {
		c, close := listFixtureClient(func(w http.ResponseWriter, r *http.Request) {
			if r.Method != "POST" || r.URL.Path != followWritePath {
				t.Error("wrong follow mutation route")
			}
			var body map[string]any
			d := json.NewDecoder(r.Body)
			d.UseNumber()
			if e := d.Decode(&body); e != nil {
				t.Fatal(e)
			}
			action := 35
			if enabled {
				action = 34
			}
			if asInt(body["action_type"]) != action || body["object_id"] != followFixtureID || asInt(body["object_type"]) != 10 {
				t.Error("wrong follow body")
			}
			ioJSON(w, `{"code":0,"data":{}}`)
		})
		if e := c.SetFollowUpdate(context.Background(), followFixtureID, enabled); e != nil {
			t.Fatal(e)
		}
		close()
	}
}

func TestFollowMembershipDoesNotTreatAlbumAsDirectOrMalformedAsEmpty(t *testing.T) {
	for _, mode := range []string{"album", "invalid", "direct"} {
		c, close := listFixtureClient(func(w http.ResponseWriter, r *http.Request) {
			switch mode {
			case "album":
				ioJSON(w, `{"code":0,"data":{"mix_data":[{"album":{"album_id":"7650476176527343678","album_name":"合集","album_video_list":[{"video_id":"12345678","expand":{"series_id":"7690163276214176792"}}]}}],"comment_list_info":{"has_more":false}}}`)
			case "invalid":
				ioJSON(w, `{"code":0,"data":{"mix_data":[]}}`)
			default:
				ioJSON(w, `{"code":0,"data":{"mix_data":[`+followFixtureDirect+`],"comment_list_info":{"has_more":false}}}`)
			}
		})
		got, known := c.followMembership(context.Background(), followFixtureID)
		if known != (mode != "invalid") || got != (mode == "direct") {
			t.Fatalf("%s %v %v", mode, got, known)
		}
		close()
	}
}

func TestFollowUnknownIsNeverRepostedAndConfirmedByReadback(t *testing.T) {
	writes := 0
	present := false
	m := fixtureAccount(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case followWritePath:
			writes++
			ioJSON(w, `{"code":0,"data":{}}`)
		case followReadPath:
			rows := ""
			if present {
				rows = followFixtureDirect
			}
			ioJSON(w, `{"code":0,"data":{"mix_data":[`+rows+`],"comment_list_info":{"has_more":false}}}`)
		default:
			t.Error("unexpected upstream endpoint")
		}
	})
	m.disk.Profile = &accountProfile{UID: "1234567890123456", Name: "fixture"}
	m.disk.Session.Token = "fixture-token"
	if e := m.changeFollow(context.Background(), followFixtureID, true); !errors.Is(e, errFollowUnconfirmed) {
		t.Fatal(e)
	}
	if e := m.changeFollow(context.Background(), followFixtureID, true); !errors.Is(e, errFollowUnconfirmed) || writes != 1 {
		t.Fatal(e, writes)
	}
	present = true
	if e := m.changeFollow(context.Background(), followFixtureID, true); e != nil || writes != 1 {
		t.Fatal(e, writes)
	}
}
