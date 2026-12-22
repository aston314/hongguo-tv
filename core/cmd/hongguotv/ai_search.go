package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
)

const aiSearchPath = "/reading/ai_answer_card_stream/v"

// AIRecommendedSeries is deliberately built on the existing Drama model.  A
// result can therefore enter the normal detail/playback path without adding a
// second playback contract.
type AIRecommendedSeries struct {
	Drama
	Reason string `json:"reason,omitempty"`
}

type AISearchResult struct {
	Query   string                `json:"query"`
	Summary string                `json:"summary,omitempty"`
	Items   []AIRecommendedSeries `json:"items"`
}

type aiSearchAccumulator struct {
	query     string
	event     string
	data      strings.Builder
	summary   string
	items     map[string]AIRecommendedSeries
	order     []string
	errorText string
	phase     string
}

func newAISearchAccumulator(query string) *aiSearchAccumulator {
	return &aiSearchAccumulator{query: query, items: make(map[string]AIRecommendedSeries)}
}

func (a *aiSearchAccumulator) feedLine(raw string) error {
	line := strings.TrimSuffix(raw, "\r")
	if line == "" {
		return a.flush()
	}
	if strings.HasPrefix(line, ":") {
		return nil
	}
	colon := strings.IndexByte(line, ':')
	if colon <= 0 {
		return nil
	}
	field := strings.TrimSpace(line[:colon])
	value := strings.TrimLeft(line[colon+1:], " ")
	switch field {
	case "event":
		a.event = value
	case "data":
		if a.data.Len() > 0 {
			a.data.WriteByte('\n')
		}
		a.data.WriteString(value)
	}
	return nil
}

func (a *aiSearchAccumulator) finish() error {
	if err := a.flush(); err != nil {
		return err
	}
	if a.errorText != "" && len(a.items) == 0 && strings.TrimSpace(a.summary) == "" {
		return errors.New(a.errorText)
	}
	return nil
}

func (a *aiSearchAccumulator) result() AISearchResult {
	items := make([]AIRecommendedSeries, 0, len(a.order))
	for _, id := range a.order {
		if item, ok := a.items[id]; ok {
			items = append(items, item)
		}
	}
	return AISearchResult{Query: a.query, Summary: strings.TrimSpace(a.summary), Items: items}
}

func (a *aiSearchAccumulator) flush() error {
	event := strings.ToLower(strings.TrimSpace(a.event))
	payload := strings.TrimSpace(a.data.String())
	a.event = ""
	a.data.Reset()
	if event == "" && payload == "" {
		return nil
	}
	if payload == "[DONE]" {
		a.phase = "completed"
		return nil
	}
	var envelope map[string]any
	if payload != "" {
		decoder := json.NewDecoder(strings.NewReader(payload))
		decoder.UseNumber()
		if err := decoder.Decode(&envelope); err != nil {
			// A provider may send a non-JSON keepalive frame.  It is safe to
			// ignore it as long as a useful frame has already arrived.
			if event == "error" {
				a.errorText = "AI 搜剧响应格式错误"
			}
			return nil
		}
	}
	if envelope != nil {
		if code := asString(envelope["code"]); code != "" && code != "0" {
			a.errorText = firstNonEmpty(asString(envelope["err_msg"]), asString(envelope["message"]), "AI 搜剧暂不可用")
		}
		if body, ok := asMap(envelope["event_body"]); ok {
			if extra, ok := asMap(body["extra"]); ok {
				a.phase = strings.ToLower(asString(extra["answer_card_stage"]))
			}
			if raw := asString(body["msg_data"]); raw != "" {
				var message map[string]any
				if json.Unmarshal([]byte(raw), &message) == nil {
					a.parseMessage(message)
				}
			}
		}
	}
	switch {
	case event == "error":
		if a.errorText == "" {
			a.errorText = "AI 搜剧请求失败"
		}
	case event == "done" || event == "finished" || a.phase == "finished":
		a.phase = "completed"
	}
	return nil
}

var (
	aiDataBlockRE    = regexp.MustCompile(`(?s)<data-block\s+[^>]*id="([^"]+)"[^>]*>\s*</data-block>`)
	aiAnyBlockRE     = regexp.MustCompile(`(?s)<data-block[^>]*>.*?</data-block>`)
	aiEpisodeTagRE   = regexp.MustCompile(`^全?\d+集$`)
	aiBulletPrefixRE = regexp.MustCompile(`^(?:[-*•·]|\d+[.、)）])\s*`)
)

func (a *aiSearchAccumulator) parseMessage(message map[string]any) {
	rawText := asString(message["message"])
	reasons := aiBlockReasons(rawText)
	if tags, ok := message["text_tags"].([]any); ok {
		for _, rawTag := range tags {
			tag, ok := asMap(rawTag)
			if !ok {
				continue
			}
			info, ok := asMap(tag["TagInfo"])
			if !ok {
				continue
			}
			tagID := asString(info["TagID"])
			data, ok := asMap(info["Data"])
			if !ok {
				continue
			}
			cells, _ := data["CellData"].([]any)
			for _, rawCell := range cells {
				cell, ok := asMap(rawCell)
				if !ok {
					continue
				}
				videos, _ := cell["video_data"].([]any)
				for _, rawVideo := range videos {
					video, ok := asMap(rawVideo)
					if !ok {
						continue
					}
					if item, ok := parseAIRecommendedSeries(video, reasons[tagID]); ok {
						if _, exists := a.items[item.SeriesID]; !exists {
							a.order = append(a.order, item.SeriesID)
						}
						a.items[item.SeriesID] = item
					}
				}
			}
		}
	}
	if rawText != "" {
		intro := aiIntroSummary(rawText)
		if intro != "" && (a.phase == "preview" || a.summary == "") {
			a.summary = intro
		}
	}
}

func parseAIRecommendedSeries(video map[string]any, fallbackReason string) (AIRecommendedSeries, bool) {
	detail, _ := asMap(video["video_detail"])
	id := firstNonEmpty(
		asString(video["series_id"]),
		asString(detail["series_id_str"]),
		asString(detail["series_id"]),
		asString(video["book_id"]),
	)
	if !validID(id) || id == "0" {
		return AIRecommendedSeries{}, false
	}
	title := strings.TrimSpace(firstNonEmpty(
		asString(video["title"]),
		asString(detail["series_title"]),
		asString(video["series_title"]),
	))
	if title == "" {
		return AIRecommendedSeries{}, false
	}
	cover := strings.TrimSpace(firstNonEmpty(asString(video["cover"]), asString(detail["series_cover"]), asString(video["cover_url"])))
	description := strings.TrimSpace(firstNonEmpty(asString(video["video_desc"]), asString(detail["series_intro"])))
	recText := strings.TrimSpace(asString(video["rec_text"]))
	tags := make([]string, 0, 4)
	seenTags := make(map[string]bool)
	if rows, ok := video["sub_title_list"].([]any); ok {
		for _, raw := range rows {
			row, ok := asMap(raw)
			if !ok {
				continue
			}
			tag := strings.TrimSpace(asString(row["content"]))
			if tag == "" || aiEpisodeTagRE.MatchString(tag) || seenTags[tag] {
				continue
			}
			seenTags[tag] = true
			tags = append(tags, tag)
			if len(tags) >= 3 {
				break
			}
		}
	}
	if recText != "" && !seenTags[recText] {
		tags = append(tags, recText)
	}
	reason := cleanAIText(firstNonEmpty(asString(video["recommend_info"]), fallbackReason))
	drama := Drama{
		SeriesID:      id,
		Title:         title,
		Cover:         cover,
		CoverFallback: browserCoverFallback(cover),
		Intro:         description,
		EpisodeCount:  maxAIInt(asInt(video["episode_cnt"]), asInt(detail["episode_cnt"])),
		Tags:          tags,
		Heat:          strings.TrimSpace(strings.TrimSuffix(recText, "热度")),
		FollowCount:   maxInt64(asInt64(detail["followed_cnt"]), 0),
		Score:         strings.TrimSpace(asString(video["score"])),
	}
	return AIRecommendedSeries{Drama: drama, Reason: reason}, true
}

func aiBlockReasons(message string) map[string]string {
	out := make(map[string]string)
	matches := aiDataBlockRE.FindAllStringSubmatchIndex(message, -1)
	cursor := 0
	for _, match := range matches {
		if len(match) < 4 {
			continue
		}
		id := strings.TrimSpace(message[match[2]:match[3]])
		if id == "" {
			continue
		}
		segment := message[cursor:match[0]]
		cursor = match[1]
		lines := strings.Split(segment, "\n")
		for i := len(lines) - 1; i >= 0; i-- {
			if reason := cleanAIText(lines[i]); reason != "" {
				out[id] = reason
				break
			}
		}
	}
	return out
}

func aiIntroSummary(message string) string {
	first := len(message)
	if match := aiDataBlockRE.FindStringIndex(message); match != nil {
		first = match[0]
	}
	lines := strings.Split(message[:first], "\n")
	var out []string
	for _, line := range lines {
		line = strings.TrimSpace(line)
		if line == "" {
			if len(out) > 0 {
				break
			}
			continue
		}
		if aiBulletPrefixRE.MatchString(line) {
			break
		}
		out = append(out, line)
		if len(strings.Join(out, " ")) >= 76 {
			break
		}
	}
	summary := cleanAIText(strings.Join(out, " "))
	if len([]rune(summary)) > 76 {
		runes := []rune(summary)
		summary = string(runes[:75]) + "…"
	}
	return summary
}

func cleanAIText(raw string) string {
	raw = aiAnyBlockRE.ReplaceAllString(raw, " ")
	raw = strings.NewReplacer("*", "", "_", "", "`", "", "#", "").Replace(raw)
	raw = strings.TrimSpace(aiBulletPrefixRE.ReplaceAllString(strings.TrimSpace(raw), ""))
	return strings.Join(strings.Fields(raw), " ")
}

func maxAIInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}

func maxInt64(a, b int64) int64 {
	if a > b {
		return a
	}
	return b
}

func aiSearchBases(base string) []string {
	parsed, err := url.Parse(base)
	if err != nil || parsed.Scheme == "" || parsed.Host == "" || !strings.HasSuffix(parsed.Hostname(), ".fqnovel.com") {
		return []string{strings.TrimRight(base, "/")}
	}
	const suffix = ".fqnovel.com"
	hosts := []string{
		"api5-normal-sinfonlinea" + suffix,
		"api5-normal-hl" + suffix,
		"api5-normal-lf" + suffix,
		"api5-normal-sinfonlineb" + suffix,
	}
	out := make([]string, 0, len(hosts))
	for _, host := range hosts {
		out = append(out, parsed.Scheme+"://"+host)
	}
	return out
}

// AISearch uses the same registered device and local signer as the existing
// search/playback code.  Only the response transport is different because the
// upstream endpoint is SSE rather than JSON.
func (c *passportClient) AISearch(ctx context.Context, query string) (AISearchResult, error) {
	query = strings.TrimSpace(query)
	if query == "" || len([]rune(query)) > 120 {
		return AISearchResult{}, errors.New("请输入剧情描述或关键词")
	}
	// The AI recommendation endpoint accepts anonymous device-signed requests.
	// Keep this call independent from the user's Passport login: account
	// credentials are not needed here and can make persisted sessions fail
	// with HTTP 400. Retain only the device identity required for signing.
	aiClient := *c
	aiClient.session = cloneAccountSession(c.session)
	aiClient.session.Token = ""
	aiClient.session.Cookies = map[string]string{}
	if aiClient.session.Registered && aiClient.session.InstallID != "" {
		aiClient.session.Cookies["install_id"] = aiClient.session.InstallID
	}
	ctx, cancel := context.WithTimeout(ctx, 38*time.Second)
	defer cancel()
	body, err := json.Marshal(map[string]any{
		"query": query, "conv_app_id": 1000, "ai_answer_card_scene": 1,
		"scene": "search", "event": "user_query",
	})
	if err != nil {
		return AISearchResult{}, errors.New("AI 搜剧请求生成失败")
	}
	var lastErr error
	for _, base := range aiSearchBases(c.base) {
		acc := newAISearchAccumulator(query)
		req, err := aiClient.newAISignedRequest(ctx, base, aiSearchPath, http.MethodPost, body, "application/json; charset=utf-8")
		if err != nil {
			lastErr = err
			continue
		}
		req.Header.Set("Accept", "text/event-stream")
		req.Header.Set("Cache-Control", "no-cache")
		resp, err := c.http.Do(req)
		if err != nil {
			lastErr = err
			continue
		}
		if resp.StatusCode != http.StatusOK {
			io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
			resp.Body.Close()
			lastErr = fmt.Errorf("AI 搜剧返回 HTTP %d", resp.StatusCode)
			continue
		}
		scanner := bufio.NewScanner(resp.Body)
		scanner.Buffer(make([]byte, 4096), 1<<20)
		for scanner.Scan() {
			if err := acc.feedLine(scanner.Text()); err != nil {
				lastErr = err
				break
			}
		}
		scanErr := scanner.Err()
		resp.Body.Close()
		if scanErr != nil {
			lastErr = errors.New("AI 搜剧响应读取失败")
			continue
		}
		if err := acc.finish(); err != nil {
			lastErr = err
			continue
		}
		result := acc.result()
		if len(result.Items) == 0 && strings.TrimSpace(result.Summary) == "" {
			lastErr = errors.New("AI 搜剧没有返回可用剧集")
			continue
		}
		return result, nil
	}
	if lastErr == nil {
		lastErr = errors.New("AI 搜剧暂时不可用")
	}
	return AISearchResult{}, lastErr
}

func (c *passportClient) newAISignedRequest(ctx context.Context, base, path, method string, body []byte, contentType string) (*http.Request, error) {
	q := passportQuery(c.session)
	raw, headers, err := signPassportRequestVersion(q, body, time.Now().UnixMilli(), c.session.DeviceID, firstNonEmpty(c.signatureVersion, "7.3.5.32"))
	if err != nil {
		return nil, err
	}
	request, err := http.NewRequestWithContext(ctx, method, strings.TrimRight(base, "/")+path+"?"+raw, bytes.NewReader(body))
	if err != nil {
		return nil, errors.New("AI 搜剧请求地址无效")
	}
	request.Header = headers
	request.Header.Set("User-Agent", defaultHongguoUA)
	request.Header.Set("Accept", "text/event-stream")
	request.Header.Set("Content-Type", contentType)
	request.Header.Set("X-XS-From-Web", "0")
	request.Header.Set("Sdk-Version", "2")
	request.Header.Set("Passport-Sdk-Version", "6031190")
	request.Header.Set("X-SS-DP", "8662")
	request.Header.Set("X-Tt-Store-Region", "cn")
	request.Header.Set("X-Tt-Store-Region-Src", "did")
	if c.session.Token != "" {
		request.Header.Set("X-Tt-Token", c.session.Token)
	}
	for k, v := range c.session.Cookies {
		if strings.TrimSpace(k) != "" && strings.TrimSpace(v) != "" {
			request.AddCookie(&http.Cookie{Name: k, Value: v})
		}
	}
	return request, nil
}

func (s *server) aiSearch(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	var input struct {
		Query string `json:"query"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 32<<10)).Decode(&input); err != nil {
		writeError(w, http.StatusBadRequest, "剧情描述无效")
		return
	}
	query := strings.TrimSpace(input.Query)
	if query == "" || len([]rune(query)) > 120 {
		writeError(w, http.StatusBadRequest, "请输入剧情描述或关键词")
		return
	}
	client, generation, err := s.accounts.searchClient(r.Context())
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	result, err := client.AISearch(r.Context(), query)
	if !s.accounts.sameGeneration(generation) {
		writeError(w, http.StatusConflict, errAccountChanged.Error())
		return
	}
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "data": result})
}
