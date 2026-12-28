package main

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"strconv"
	"strings"
)

// Homepage discovery uses the server's current recommendation context, not a
// fixed mall cell. The follow channel retains its separately verified contract.
// Only metadata is fetched here; no playback or engagement calls are made.
func (c *passportClient) DiverseRecommendations(ctx context.Context, q url.Values) (ListResult, error) {
	tab := firstNonEmpty(q.Get("channel"), "16")
	if tab != "16" && tab != "36" && tab != "39" {
		return ListResult{}, errors.New("推荐频道无效")
	}
	offset := asInt(q.Get("offset"))
	if offset < 0 || offset > 100000 {
		return ListResult{}, errors.New("推荐分页位置无效")
	}
	shown := q.Get("shown")
	// Only recent precise numeric series identifiers, never account information.
	for _, id := range strings.Split(shown, ",") {
		if id != "" && (!validID(id) || len(id) > 24) {
			return ListResult{}, errors.New("推荐去重标识无效")
		}
	}
	if tab != "16" {
		scene, genre := "default", "short_play"
		if tab == "36" {
			scene, genre = "comic_series", "comic_series"
		}
		selection := map[string][]string{"genre": {genre}, "sort": {}, "gender": {}, "category_dim_theme": {}, "category_dim_role": {}, "category_dim_epoch": {}, "online_time": {}, "creation_status": {}}
		data, err := c.cloudJSON(ctx, "/reading/distribution/category/landpage/v/", http.MethodPost, nil, map[string]any{"req_scene": scene, "offset": offset, "limit": 24, "req_type": "only_content", "need_selector_panel": false, "client_req_type": 3, "select_items": selection, "session_id": q.Get("session_id"), "filter_ids": shown})
		if err != nil {
			return ListResult{}, err
		}
		d, err := dataMap(data)
		if err != nil {
			return ListResult{}, err
		}
		out := ListResult{CategoryResult: listCursor(d), FeedMode: "category"}
		appendDramas(d["video_data"], &out.Items)
		stopStalledPage(&out, offset)
		return out, nil
	}
	// The copy changes only recommendation metadata version, not account or player.
	client := *c
	client.signatureVersion = "7.4.3.32"
	params := url.Values{"version_code": {"74332"}, "version_name": {"7.4.3.32"}, "manifest_version_code": {"74332"}, "update_version_code": {"74332"}, "bottom_tab_type": {"7"}, "landing_bottom_tab_type": {"7"}, "tab_type": {"16"}, "client_template": {"7"}, "need_personal_recommend": {"1"}, "offset": {strconv.Itoa(offset)}, "session_id": {q.Get("session_id")}, "filter_ids": {shown}, "client_req_type": {"1"}}
	mode := q.Get("feed_mode")
	cell, plan, version := q.Get("feed_cell"), q.Get("feed_plan"), q.Get("feed_version")
	if len(version) > 4096 || strings.ContainsAny(version, "\r\n\x00") {
		return ListResult{}, errors.New("推荐版本标识无效")
	}
	path := "/reading/bookapi/bookmall/tab/v1/"
	if offset > 0 {
		params.Set("client_req_type", "2")
	}
	if mode == "cell" {
		if !validID(cell) || !validID(plan) || cell == "0" || plan == "0" || len(cell) > 30 || len(plan) > 30 {
			return ListResult{}, errors.New("推荐分页标识无效")
		}
		path = "/reading/bookapi/bookmall/cell/change/v1/"
		params.Set("cell_id", cell)
		params.Set("plan_id", plan)
		params.Set("version_tag", version)
		params.Set("change_type", "0")
		params.Set("client_req_type", "2")
	} else if mode != "" && mode != "tab" {
		return ListResult{}, errors.New("推荐分页模式无效")
	}
	payload, err := client.cloudJSON(ctx, path, http.MethodGet, params, nil)
	if err != nil {
		return ListResult{}, err
	}
	d, err := dataMap(payload)
	if err != nil {
		return ListResult{}, err
	}
	if mode == "cell" {
		view, _ := asMap(d["cell_view"])
		if view == nil {
			return ListResult{}, errors.New("推荐续页数据缺失")
		}
		cells, _ := view["cell_data"].([]any)
		if cells == nil {
			cells = []any{view}
		}
		items, diag := parseFeedDramas(cells)
		out := ListResult{CategoryResult: listCursor(d), FeedMode: "cell", FeedCell: cell, FeedPlan: plan, FeedVersion: version, FeedDiagnostics: &diag}
		out.Items = items
		// Some valid recommendation responses report false despite real new pages.
		// A real advancing server cursor plus records permits continuation; the UI
		// stops after 3 duplicate/empty batches or 100 requests.
		out.HasMore = out.NextOffset > offset && diag.RecordsSeen > 0
		return out, nil
	}
	tabs, _ := d["tab_item"].([]any)
	for _, v := range tabs {
		selected, _ := asMap(v)
		if asString(selected["tab_type"]) != "16" {
			continue
		}
		cells, _ := selected["cell_data"].([]any)
		items, diag := parseFeedDramas(cells)
		result := ListResult{CategoryResult: CategoryResult{Items: items, SessionID: asString(selected["session_id"])}, FeedMode: "tab", FeedDiagnostics: &diag}
		result.FeedVersion = asString(selected["version_tag"])
		if len(result.FeedVersion) > 4096 || strings.ContainsAny(result.FeedVersion, "\r\n\x00") {
			return ListResult{}, errors.New("推荐版本标识无效")
		}
		if asBool(selected["bottom_unlimited"]) && asInt(selected["client_template"]) == 7 {
			plan = firstNonEmpty(asString(selected["bookstore_id"]), asString(d["bookstore_id"]))
			for _, raw := range cells {
				entry, _ := asMap(raw)
				cell = firstNonEmpty(asString(entry["cell_id_str"]), asString(entry["cell_id"]))
				if validID(cell) && cell != "0" && len(cell) <= 30 && validID(plan) && plan != "0" && len(plan) <= 30 {
					result.FeedMode = "cell"
					result.FeedCell = cell
					result.FeedPlan = plan
					result.HasMore = true
					return result, nil
				}
			}
		}
		// Ordinary tab replies count raw source records, not displayed unique cards.
		result.NextOffset = offset + diag.RecordsSeen
		result.HasMore = diag.RecordsSeen > 0
		return result, nil
	}
	return ListResult{}, errors.New("推荐响应没有对应频道")
}
