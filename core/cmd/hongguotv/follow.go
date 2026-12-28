package main

import (
	"context"
	"crypto/rand"
	"encoding/binary"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

const followReadPath = "/novel/articleapi/relation/get_user_action/v1/"
const followWritePath = "/novel/articleapi/do_action/v1/"
const followReadBase = "https://api5-normal-sinfonlineb.fqnovel.com"

var errFollowRejected = errors.New("红果未接受此次追更操作")
var errFollowUnconfirmed = errors.New("追更状态尚未确认，请稍后再点核对；不会重复提交")

func followHeaders(c *passportClient) http.Header {
	h := make(http.Header)
	if v := c.session.Cookies["passport_csrf_token"]; v != "" {
		h.Set("X-Tt-Passport-Csrf-Token", v)
	}
	var n [4]byte
	if _, e := rand.Read(n[:]); e == nil {
		h.Set("X-Reading-Request", strconv.FormatInt(time.Now().UnixMilli(), 10)+"-"+strconv.FormatUint(uint64(binary.LittleEndian.Uint32(n[:])%900000000+100000000), 10))
	}
	return h
}

func validFollowCursor(cursor string) bool {
	return len(cursor) <= 2048 && strings.IndexFunc(cursor, func(r rune) bool { return r < 32 || r == 127 }) < 0
}

// Real phone following list, independent from reservations and actor follows.
func (c *passportClient) FollowUpdates(ctx context.Context, q url.Values) (ListResult, error) {
	cursor := firstNonEmpty(q.Get("cursor"), "0")
	if !validFollowCursor(cursor) {
		return ListResult{}, errors.New("追更分页位置无效")
	}
	client := *c
	client.session = cloneAccountSession(c.session)
	if client.base == passportAPI {
		client.base = followReadBase
	}
	p, e := client.cloudJSONBody(ctx, followReadPath, http.MethodGet, url.Values{"action_channel": {"9"}, "count": {"20"}, "cursor_str": {cursor}}, nil, "", followHeaders(&client))
	if e != nil {
		return ListResult{}, e
	}
	return parseFollowPage(p, cursor)
}

func parseFollowPage(p map[string]any, cursor string) (ListResult, error) {
	d, e := dataMap(p)
	if e != nil {
		return ListResult{}, e
	}
	rows, ok := d["mix_data"].([]any)
	info, infoOK := asMap(d["comment_list_info"])
	more, moreOK := info["has_more"].(bool)
	if !ok || len(rows) > 200 || !infoOK || !moreOK {
		return ListResult{}, errors.New("追更列表格式异常，未确认为空")
	}
	next := ""
	if more {
		next = asString(info["cursor"])
		if next == "" || next == cursor || !validFollowCursor(next) || len(rows) == 0 {
			return ListResult{}, errors.New("追更分页未前进")
		}
	}
	result := ListResult{CategoryResult: CategoryResult{Items: []Drama{}, HasMore: more}, NextCursor: next, Source: "follow_updates"}
	directSeen := map[string]bool{}
	albums := map[string]bool{}
	albumRows := []Drama{}
	for _, raw := range rows {
		row, ok := asMap(raw)
		if !ok {
			return ListResult{}, errors.New("追更条目格式异常")
		}
		if album, ok := asMap(row["album"]); ok && row["video"] == nil {
			aid, title := asString(album["album_id"]), asString(album["album_name"])
			children, ok := album["album_video_list"].([]any)
			if !validID(aid) || albums[aid] || strings.TrimSpace(title) == "" || !ok || len(children) > 1000 || len(albumRows)+len(children) > 2000 {
				return ListResult{}, errors.New("追更合集格式异常")
			}
			albums[aid] = true
			childSeen := map[string]bool{}
			for _, child := range children {
				video, ok := asMap(child)
				if !ok {
					return ListResult{}, errors.New("追更合集剧目格式异常")
				}
				expand, _ := asMap(video["expand"])
				sid := asString(expand["series_id"])
				item, valid := followDrama(video)
				if validID(sid) {
					// The album entry's video_id can identify the reference rather than the series.
					if !valid || item.SeriesID != sid {
						item = Drama{SeriesID: sid, Title: title, MetadataPending: true}
					}
				} else if !valid {
					return ListResult{}, errors.New("追更合集剧目标识异常")
				}
				if childSeen[item.SeriesID] {
					return ListResult{}, errors.New("追更合集剧目重复")
				}
				childSeen[item.SeriesID] = true
				item.Followed = false
				item.FollowingUpdate = false
				item.FollowAlbumID = aid
				item.FollowAlbumTitle = title
				albumRows = append(albumRows, item)
			}
			continue
		}
		video, ok := asMap(row["video"])
		if !ok || row["album"] != nil {
			return ListResult{}, errors.New("追更条目类型尚未识别")
		}
		item, ok := followDrama(video)
		if !ok || directSeen[item.SeriesID] {
			return ListResult{}, errors.New("追更剧集信息异常")
		}
		directSeen[item.SeriesID] = true
		result.Items = append(result.Items, item)
	}
	for _, item := range albumRows {
		// Direct membership wins over a reference in an album.
		if directSeen[item.SeriesID] {
			continue
		}
		directSeen[item.SeriesID] = true
		result.Items = append(result.Items, item)
	}
	return result, nil
}

func followDrama(raw any) (Drama, bool) {
	video, ok := asMap(raw)
	if !ok {
		return Drama{}, false
	}
	common, commonOK := asMap(video["common"])
	expand, expandOK := asMap(video["expand"])
	sid := firstNonEmpty(asString(video["video_id"]), asString(video["video_id_str"]))
	if !commonOK || !expandOK || !validID(sid) || strings.TrimSpace(asString(common["title"])) == "" || asInt(expand["episode_cnt"]) < 1 || asInt(expand["episode_cnt"]) > 100000 {
		return Drama{}, false
	}
	merged := map[string]any{}
	for k, v := range common {
		merged[k] = v
	}
	for k, v := range expand {
		merged[k] = v
	}
	for _, k := range []string{"extra", "update_info"} {
		if extra, ok := asMap(expand[k]); ok {
			for key, value := range extra {
				merged[key] = value
			}
		}
	}
	merged["series_id_str"] = sid
	merged["series_id"] = sid
	item, ok := normalizeDrama(merged)
	if !ok {
		return Drama{}, false
	}
	item.SeriesID = sid
	item.Title = asString(common["title"])
	item.EpisodeCount = asInt(expand["episode_cnt"])
	if item.Cover == "" {
		item.Cover = firstNonEmpty(asString(common["thumb_url"]), asString(common["thumb"]))
	}
	item.FollowingUpdate = true
	item.Followed = true
	item.LatestWatchedEpisode = firstPositive(asInt(expand["latest_watched_vid_index"]), asInt(expand["latest_watched_index"]))
	item.HasWatchedLatest = asBool(expand["has_watched_latest_episode"])
	return item, true
}

// Presence of a direct series confirms addition. Absence is meaningful only
// after a complete valid list traversal; album children never count as direct.
func (c *passportClient) followMembership(ctx context.Context, id string) (bool, bool) {
	q := url.Values{}
	visited := map[string]bool{}
	seen := map[string]bool{}
	for page := 0; page < 3; page++ {
		result, e := c.FollowUpdates(ctx, q)
		if e != nil {
			return false, false
		}
		for _, item := range result.Items {
			if item.FollowAlbumID != "" {
				continue
			}
			if seen[item.SeriesID] {
				return false, false
			}
			seen[item.SeriesID] = true
			if item.SeriesID == id {
				return true, true
			}
		}
		if !result.HasMore {
			return false, true
		}
		if result.NextCursor == "" || visited[result.NextCursor] {
			return false, false
		}
		visited[result.NextCursor] = true
		q.Set("cursor", result.NextCursor)
	}
	return false, false
}

func (c *passportClient) SetFollowUpdate(ctx context.Context, id string, enabled bool) error {
	if !validID(id) {
		return errors.New("追更项目无效")
	}
	action := 35
	if enabled {
		action = 34
	}
	body := map[string]any{"action_type": action, "object_id": id, "object_type": 10, "business_param": map[string]any{"book_id": 0, "has_aigc_content": false, "modify_count": 0, "shark_param": playerShark()}}
	b, e := json.Marshal(body)
	if e != nil {
		return e
	}
	p, e := c.requestWithSignatureHeaders(ctx, followWritePath, http.MethodPost, nil, b, "application/json; charset=utf-8", passportSignatureFull, followHeaders(c))
	if e != nil {
		return errFollowUnconfirmed
	}
	code, ok := p["code"]
	if !ok {
		return errFollowUnconfirmed
	}
	if asString(code) != "0" {
		return errFollowRejected
	}
	if nested := passportErrorCode(p); nested != "" && nested != "0" {
		return errFollowRejected
	}
	return nil
}
