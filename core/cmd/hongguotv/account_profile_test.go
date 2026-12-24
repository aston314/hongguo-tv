package main

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"
)

func TestAccountProfileShapes(t *testing.T) {
	b, err := os.ReadFile("testdata/account-profile.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Case, UID, Name, Avatar string
		Payload                 json.RawMessage
	}
	if err = json.Unmarshal(b, &cases); err != nil {
		t.Fatal(err)
	}
	for _, tc := range cases {
		t.Run(tc.Case, func(t *testing.T) {
			var p map[string]any
			if err := json.Unmarshal(tc.Payload, &p); err != nil {
				t.Fatal(err)
			}
			got := extractAccountProfile(p, tc.UID)
			if got.Name != tc.Name || got.Avatar != tc.Avatar || got.UID != "" {
				t.Fatalf("unexpected display profile: %+v", got)
			}
		})
	}
}

func profileLogin(t *testing.T, m *accountManager) {
	t.Helper()
	session := cloneAccountSession(m.disk.Session)
	session.Registered = true
	session.Token = "fixture-original-token"
	session.Cookies["sessionid"] = "fixture-original-session"
	err := m.finishAccountSession(context.Background(), m.generation, session, &accountProfile{UID: "7391234567890123456", Name: "用户12345678", Phone: "138****0000"}, "phone")
	if err != nil {
		t.Fatal(err)
	}
}

func TestAccountProfileRefreshFallbackPersistsWithoutChangingIdentity(t *testing.T) {
	var info, fallback atomic.Int32
	m := fixtureAccount(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Tt-Token") != "fixture-original-token" {
			t.Error("profile request lost authenticated context")
		}
		switch r.URL.Path {
		case "/reading/user/info/v1/":
			info.Add(1)
			// The info endpoint has only an avatar; profile/get supplies the nickname.
			ioJSON(w, `{"code":0,"data":{"user_name":"用户12345678","expand_avatar_url":"https://p3-reading.byteimg.com/info.jpg"}}`)
		case "/reading/user/profile/get/v":
			fallback.Add(1)
			if r.URL.Query().Get("target_user_id") != "7391234567890123456" || r.URL.Query().Get("user_id") != "7391234567890123456" {
				t.Error("fallback lost exact owner ID")
			}
			w.Header().Set("X-Tt-Token", "fixture-must-not-replace-current-token")
			ioJSON(w, `{"code":0,"data":{"ugc_user":{"user_id_str":"7391234567890123456","base_info":{"user_name":"官方昵称","user_avatar":"https://p3-reading.byteimg.com/fallback.jpg"}}}}`)
		default:
			t.Error("profile refresh touched another API")
		}
	})
	profileLogin(t, m)
	store := m.store
	m.refreshAccountProfile(context.Background())
	status := m.status()
	if status.Profile.Name != "官方昵称" || status.Profile.Avatar != "https://p3-reading.byteimg.com/info.jpg" || status.Profile.Phone != "138****0000" {
		t.Fatalf("display metadata incomplete: %+v", status.Profile)
	}
	if m.store != store || m.disk.Session.Token != "fixture-original-token" || m.disk.Profile.UID != "7391234567890123456" || !status.LoggedIn {
		t.Fatal("optional metadata changed account ownership/session")
	}
	if info.Load() != 1 || fallback.Load() != 1 {
		t.Fatal("unexpected request count")
	}
	restored, err := newAccountManager(m.dir, m.guest, nil)
	if err != nil {
		t.Fatal(err)
	}
	if *restored.status().Profile != *status.Profile {
		t.Fatal("enriched display profile was not restored")
	}
}

func TestAccountProfileRefreshInfoPriorityAndFailurePreservation(t *testing.T) {
	var mode atomic.Int32
	var fallback atomic.Int32
	m := fixtureAccount(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/reading/user/profile/get/v" {
			fallback.Add(1)
		}
		switch mode.Load() {
		case 0:
			ioJSON(w, `{"code":0,"data":{"user_name":"官方昵称","avatar_url":"https://p3-reading.byteimg.com/avatar.jpg"}}`)
		case 1:
			ioJSON(w, `{"code":0,"data":{"name":"用户12345678"}}`)
		case 2:
			w.WriteHeader(503)
		case 3:
			ioJSON(w, `{"code":0,"data":{"user_id":"987654321","user_name":"错误账号","avatar_url":"https://p3-reading.byteimg.com/wrong.jpg"}}`)
		case 4:
			ioJSON(w, `{"code":0,"data":{"error_code":401,"user_name":"失败响应"}}`)
		}
	})
	profileLogin(t, m)
	m.refreshAccountProfile(context.Background())
	if fallback.Load() != 0 {
		t.Fatal("complete info caused an unnecessary fallback")
	}
	want := *m.status().Profile
	for _, n := range []int32{1, 2, 3, 4} {
		mode.Store(n)
		m.refreshAccountProfile(context.Background())
		if *m.status().Profile != want || m.status().Error != "" || m.status().Sync.Error != "" {
			t.Fatalf("failed/partial profile changed usable state for case %d", n)
		}
	}
}

func TestAccountProfileLateReplyCannotRestorePreviousLogin(t *testing.T) {
	entered, release := make(chan struct{}), make(chan struct{})
	m := fixtureAccount(t, func(w http.ResponseWriter, r *http.Request) {
		close(entered)
		<-release
		ioJSON(w, `{"code":0,"data":{"user_name":"旧会话昵称","avatar_url":"https://p3-reading.byteimg.com/old.jpg"}}`)
	})
	profileLogin(t, m)
	done := make(chan struct{})
	go func() { m.refreshAccountProfile(context.Background()); close(done) }()
	<-entered
	if err := m.logout(); err != nil {
		t.Fatal(err)
	}
	// The same UID can log in again; generation must still reject the old reply.
	profileLogin(t, m)
	close(release)
	<-done
	if m.status().Profile.Name != "用户12345678" || m.status().Profile.Avatar != "" {
		t.Fatal("previous login reply changed the new session")
	}
}

func TestAccountProfileSaveFailureKeepsUsableProfile(t *testing.T) {
	m := fixtureAccount(t, func(w http.ResponseWriter, r *http.Request) {
		ioJSON(w, `{"code":0,"data":{"user_name":"官方昵称","avatar_url":"https://p3-reading.byteimg.com/avatar.jpg"}}`)
	})
	profileLogin(t, m)
	want := *m.status().Profile
	m.dir = filepath.Join(m.dir, "missing-directory")
	m.refreshAccountProfile(context.Background())
	if *m.status().Profile != want || !m.status().LoggedIn || m.status().Error != "" {
		t.Fatal("optional profile persistence failure changed login")
	}
}

func TestAccountProfileWorkerRefreshesRestoredLoginWithoutBlockingStatus(t *testing.T) {
	entered, release := make(chan struct{}), make(chan struct{})
	m := fixtureAccount(t, func(w http.ResponseWriter, r *http.Request) {
		close(entered)
		<-release
		ioJSON(w, `{"code":0,"data":{"user_name":"官方昵称","avatar_url":"https://p3-reading.byteimg.com/avatar.jpg"}}`)
	})
	profileLogin(t, m)
	// Recreate the manager to exercise startup rather than a fresh login signal.
	restored, err := newAccountManager(m.dir, m.guest, nil)
	if err != nil {
		t.Fatal(err)
	}
	restored.newClient = m.newClient
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	stopped := make(chan struct{})
	go func() { restored.run(ctx); close(stopped) }()
	select {
	case <-entered:
	case <-time.After(time.Second):
		t.Fatal("restored login did not refresh")
	}
	if !restored.status().LoggedIn {
		t.Fatal("profile fetch blocked/revoked restored login")
	}
	close(release)
	deadline := time.Now().Add(time.Second)
	for restored.status().Profile.Name != "官方昵称" && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}
	if restored.status().Profile.Name != "官方昵称" {
		t.Fatal("background display profile not published")
	}
	cancel()
	<-stopped
}
