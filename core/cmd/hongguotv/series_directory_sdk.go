package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"

	"github.com/beilunyang/openhongguo/adapters/memstore"
	"github.com/beilunyang/openhongguo/sdk"
)

const maxPlayerDirectoryResponse = 8 << 20

// playerDirectoryTransport lets the reference SDK use the app's configured
// network transport and proxy without exposing account cookies or response
// bodies to logs.
type playerDirectoryTransport struct {
	client *http.Client
}

func (t playerDirectoryTransport) Do(ctx context.Context, req *sdk.Request) (*sdk.Response, error) {
	if req == nil {
		return nil, errors.New("nil player-directory request")
	}
	method := req.Method
	if method == "" {
		method = http.MethodGet
	}
	httpReq, err := http.NewRequestWithContext(ctx, method, req.URL, bytes.NewReader(req.Body))
	if err != nil {
		return nil, errors.New("invalid player-directory request")
	}
	for key, value := range req.Headers {
		httpReq.Header.Set(key, value)
	}
	response, err := t.client.Do(httpReq)
	if err != nil {
		return nil, errors.New("player-directory request failed")
	}
	defer response.Body.Close()

	body, err := io.ReadAll(io.LimitReader(response.Body, maxPlayerDirectoryResponse+1))
	if err != nil {
		return nil, errors.New("player-directory response could not be read")
	}
	if len(body) > maxPlayerDirectoryResponse {
		return nil, errors.New("player-directory response exceeded the size limit")
	}
	headers := make(map[string]string, len(response.Header))
	for key, values := range response.Header {
		if strings.EqualFold(key, "Set-Cookie") || strings.EqualFold(key, "Cookie") || len(values) == 0 {
			continue
		}
		headers[key] = values[0]
	}
	cookies := make(map[string]string)
	for _, cookie := range response.Cookies() {
		if cookie.Name != "" {
			cookies[cookie.Name] = cookie.Value
		}
	}
	return &sdk.Response{StatusCode: response.StatusCode, Headers: headers, Body: body, Cookies: cookies}, nil
}

func (c *hongguoClient) playerDirectorySDK() (*sdk.Client, error) {
	c.playerDirectoryMu.Lock()
	defer c.playerDirectoryMu.Unlock()
	if c.playerDirectory != nil {
		return c.playerDirectory, nil
	}
	apiOrigin := strings.TrimRight(c.apiBase, "/")
	registerOrigin := strings.TrimRight(c.registerBase, "/")
	if registerOrigin == "" {
		registerOrigin = defaultRegisterAPI
	}
	client, err := sdk.NewClient(sdk.Options{
		Transport:      playerDirectoryTransport{client: c.httpClient},
		ProfileStore:   memstore.New(),
		APIOrigin:      apiOrigin,
		RegisterOrigin: registerOrigin,
		RetryAttempts:  2,
	})
	if err != nil {
		return nil, fmt.Errorf("initialize player directory client: %w", err)
	}
	c.playerDirectory = client
	return client, nil
}

func (c *hongguoClient) playerSeriesDirectory(ctx context.Context, seriesID string) (SeriesDetailResult, error) {
	client, err := c.playerDirectorySDK()
	if err != nil {
		return SeriesDetailResult{}, err
	}
	details, err := client.GetSeriesBatch(ctx, []string{seriesID})
	if err != nil {
		return SeriesDetailResult{}, err
	}
	if len(details) != 1 || details[0].Series == nil || details[0].Series.ID != seriesID {
		return SeriesDetailResult{}, errors.New("player batch returned a different series")
	}
	series := details[0].Series
	if int(series.ContentType) == 1003 || series.EpisodeCount < 0 || series.EpisodeCount > 10000 || len(details[0].Episodes) != series.EpisodeCount {
		return SeriesDetailResult{}, errors.New("player batch returned an incomplete directory")
	}
	drama := Drama{
		SeriesID:     series.ID,
		Title:        strings.TrimSpace(series.Title),
		Cover:        series.CoverURL,
		Intro:        series.Description,
		EpisodeCount: series.EpisodeCount,
		ContentType:  fmt.Sprint(int(series.ContentType)),
	}
	if drama.Title == "" {
		return SeriesDetailResult{}, errors.New("player batch series title is missing")
	}
	drama.VidList = make([]string, 0, len(details[0].Episodes))
	drama.Episodes = make([]Episode, 0, len(details[0].Episodes))
	seen := make(map[string]struct{}, len(details[0].Episodes))
	for index, episode := range details[0].Episodes {
		if !validID(episode.ID) || episode.ID == "0" || episode.SeriesID != seriesID || episode.Number != index+1 {
			return SeriesDetailResult{}, errors.New("player batch directory identity or order is invalid")
		}
		if _, exists := seen[episode.ID]; exists {
			return SeriesDetailResult{}, errors.New("player batch directory contains duplicate episodes")
		}
		seen[episode.ID] = struct{}{}
		drama.VidList = append(drama.VidList, episode.ID)
		drama.Episodes = append(drama.Episodes, Episode{
			Index:   episode.Number,
			VideoID: episode.ID,
			Title:   strings.TrimSpace(episode.Title),
			Locked:  !episode.Playable,
		})
	}
	if len(drama.VidList) > 0 {
		drama.Vid = drama.VidList[0]
	}
	drama.AccessibleEpisodeCnt = len(drama.Episodes)
	if !completeSeriesDirectory(drama) {
		return SeriesDetailResult{}, errors.New("player batch directory failed integrity checks")
	}
	return SeriesDetailResult{Drama: drama}, nil
}
