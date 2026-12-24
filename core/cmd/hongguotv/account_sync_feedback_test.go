package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func requestAccountSync(t *testing.T, m *accountManager) accountStatus {
	t.Helper()
	req := httptest.NewRequest(http.MethodPost, "/api/v1/account/sync", strings.NewReader("{}"))
	res := httptest.NewRecorder()
	(&server{accounts: m}).account(res, req)
	var payload struct {
		OK   bool          `json:"ok"`
		Data accountStatus `json:"data"`
	}
	if err := json.Unmarshal(res.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if res.Code != http.StatusOK || !payload.OK {
		t.Fatalf("sync request rejected: status=%d body=%s", res.Code, res.Body.String())
	}
	return payload.Data
}

func drainAccountWake(m *accountManager) {
	for {
		select {
		case <-m.wake:
		default:
			return
		}
	}
}

func TestAccountSyncRequestReportsQueueBeforeWorkerAndCoalesces(t *testing.T) {
	var calls atomic.Int32
	m := loggedFixture(t, func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		accountFixtureResponse(w, r.URL.Path, false)
	})
	drainAccountWake(m)
	m.syncError = "previous failure"
	for i := 0; i < 5; i++ {
		status := requestAccountSync(t, m)
		if status.Sync.State != "queued" || status.Sync.Error != "" || status.Sync.LastSync != 0 {
			t.Fatalf("accepted request was reported as completed: %+v", status.Sync)
		}
	}
	if len(m.wake) != 1 || calls.Load() != 0 {
		t.Fatalf("manual requests were not coalesced: wake=%d upstream=%d", len(m.wake), calls.Load())
	}
	// Merely reading status never starts a new upstream sync.
	for i := 0; i < 10; i++ {
		if got := m.status().Sync.State; got != "queued" {
			t.Fatalf("queue disappeared before execution: %s", got)
		}
	}
	if calls.Load() != 0 {
		t.Fatal("status reads reached upstream")
	}
}

func TestAccountSyncRequestDuringExecutionDoesNotScheduleAnotherRound(t *testing.T) {
	entered, release := make(chan struct{}), make(chan struct{})
	var once sync.Once
	m := loggedFixture(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/reading/bookapi/read_history/list/v" {
			once.Do(func() { close(entered) })
			select {
			case <-release:
			case <-r.Context().Done():
				return
			}
			ioJSON(w, `{"code":0,"data":{"data_list":[],"has_more":false}}`)
			return
		}
		if r.URL.Path == "/reading/bookapi/bookshelf/video/list/v" {
			ioJSON(w, `{"code":0,"data":{"video_shelf_info":[]}}`)
			return
		}
		accountFixtureResponse(w, r.URL.Path, false)
	})
	if status := requestAccountSync(t, m); status.Sync.State != "queued" {
		t.Fatalf("request was not queued: %+v", status.Sync)
	}
	// The production worker consumes this signal before calling synchronize.
	drainAccountWake(m)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan struct{})
	go func() { defer close(done); m.synchronize(ctx) }()
	select {
	case <-entered:
	case <-time.After(3 * time.Second):
		t.Fatal("sync did not start")
	}
	for i := 0; i < 5; i++ {
		if status := requestAccountSync(t, m); status.Sync.State != "syncing" {
			t.Fatalf("running request lost its status: %+v", status.Sync)
		}
	}
	if len(m.wake) != 0 {
		t.Fatal("manual clicks scheduled another upstream round")
	}
	// A playback save during the same pull must still be allowed to request
	// a later round. Manual click coalescing must not consume that signal.
	m.signalSync()
	requestAccountSync(t, m)
	if len(m.wake) != 1 {
		t.Fatal("manual coalescing discarded a mutation wake")
	}
	close(release)
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("sync did not finish")
	}
	status := m.status().Sync
	if status.State != "idle" || status.LastSync == 0 || status.Error != "" {
		t.Fatalf("completed sync not reported: %+v", status)
	}
}

func TestAccountSyncQueueClearsOnFailureRetryAndLogout(t *testing.T) {
	m := loggedFixture(t, func(w http.ResponseWriter, r *http.Request) {
		ioJSON(w, `{"code":401,"message":"expired"}`)
	})
	requestAccountSync(t, m)
	m.synchronize(context.Background())
	if len(m.wake) != 0 {
		t.Fatal("a wake already covered by this sync scheduled another round")
	}
	if status := m.status().Sync; status.State != "error" || status.Error == "" || status.LastSync != 0 {
		t.Fatalf("failed sync reported completion or remained queued: %+v", status)
	}
	if status := requestAccountSync(t, m).Sync; status.State != "queued" || status.Error != "" {
		t.Fatalf("retry kept stale failure: %+v", status)
	}
	if err := m.logout(); err != nil {
		t.Fatal(err)
	}
	if m.syncQueued || m.status().Sync.State != "local" {
		t.Fatal("logout retained a queued sync")
	}
	req := httptest.NewRequest(http.MethodPost, "/api/v1/account/sync", strings.NewReader("{}"))
	res := httptest.NewRecorder()
	(&server{accounts: m}).account(res, req)
	if res.Code != http.StatusBadRequest || m.syncQueued {
		t.Fatal("signed-out sync request was accepted")
	}
}
