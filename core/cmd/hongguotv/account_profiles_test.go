package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const profileA = "1234567890123456781"
const profileB = "1234567890123456782"

func loginProfileFixture(t *testing.T, m *accountManager, uid, token string) {
	t.Helper()
	session := cloneAccountSession(m.disk.Session)
	session.Token = token
	session.Cookies = map[string]string{"sessionid": "cookie-" + token}
	if err := m.finishAccountSession(context.Background(), m.generation, session, &accountProfile{UID: uid, Name: "Fixture " + uid}, "phone"); err != nil {
		t.Fatal(err)
	}
}
func profileFixture(t *testing.T) *accountManager {
	return fixtureAccount(t, func(w http.ResponseWriter, r *http.Request) { t.Errorf("unexpected network call: %s", r.URL.Path) })
}

func TestMultipleAccountsSwitchRestartsAndOwnerIsolation(t *testing.T) {
	m := profileFixture(t)
	// Existing v1 uses the original active account fields, with no saved list.
	loginProfileFixture(t, m, profileA, "synthetic-A")
	raw, err := os.ReadFile(filepath.Join(m.dir, "account.json"))
	if err != nil || bytes.Contains(raw, []byte("saved_accounts")) {
		t.Fatal("legacy-compatible first login changed format")
	}
	m2, err := newAccountManager(m.dir, m.guest, nil)
	if err != nil || !m2.status().LoggedIn || m2.status().Profile.UID != profileA {
		t.Fatal("active account did not migrate", err)
	}
	on := true
	owner := profileA
	entry := LibraryChange{OwnerID: &owner, Action: "favorite", Drama: libraryFixture(), Value: &on}
	if _, err = m2.changeLibrary(entry); err != nil {
		t.Fatal(err)
	}
	oldStore, oldGeneration := m2.store, m2.generation
	syncCtx, cancelSync := context.WithCancel(context.Background())
	profileCtx, cancelProfile := context.WithCancel(context.Background())
	m2.cancelSync = cancelSync
	m2.cancelProfile = cancelProfile
	m2.syncing = true
	m2.syncQueued = true
	m2.syncError = "test old error"
	if err = m2.switchAccount(""); err != nil {
		t.Fatal(err)
	}
	if m2.status().LoggedIn || hasAccountCredentials(m2.disk.Session) || m2.store != m2.guest || syncCtx.Err() == nil || profileCtx.Err() == nil || m2.sameGeneration(oldGeneration) {
		t.Fatal("guest switch did not clear old session/work")
	}
	if _, err = m2.changeLibrary(entry); err == nil {
		t.Fatal("old owner write accepted as guest")
	}
	loginProfileFixture(t, m2, profileB, "synthetic-B")
	if m2.librarySnapshot().OwnerID != profileB || len(m2.librarySnapshot().Entries) != 0 {
		t.Fatal("other account received A's records")
	}
	if err = m2.flushCloud(context.Background(), oldGeneration, oldStore, nil); !errors.Is(err, context.Canceled) {
		t.Fatal("stale cloud work was not stopped", err)
	}
	if err = m2.switchAccount(profileA); err != nil {
		t.Fatal(err)
	}
	if m2.disk.Session.Token != "synthetic-A" || m2.librarySnapshot().OwnerID != profileA || len(m2.librarySnapshot().Entries) != 1 || m2.syncError != "" {
		t.Fatal("A's session/records were not restored")
	}
	m3, err := newAccountManager(m.dir, m.guest, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err = m3.switchAccount(profileB); err != nil || m3.disk.Session.Token != "synthetic-B" || m3.librarySnapshot().OwnerID != profileB {
		t.Fatal("B's session not recovered after restart", err)
	}
	if _, err = m3.changeLibrary(entry); err == nil {
		t.Fatal("A's delayed write accepted under B")
	}
	if err = m3.logout(); err != nil {
		t.Fatal(err)
	}
	if m3.status().LoggedIn || hasAccountCredentials(m3.disk.Session) || len(m3.status().Profiles) != 1 || m3.status().Profiles[0].UID != profileA {
		t.Fatal("logout should forget only active B")
	}
	if err = m3.switchAccount(profileB); err == nil {
		t.Fatal("logged-out saved credentials remained switchable")
	}
	if err = m3.switchAccount(profileA); err != nil {
		t.Fatal(err)
	}
	if len(m3.librarySnapshot().Entries) != 1 {
		t.Fatal("A records lost")
	}
}

func TestForgetInactiveAccountRetainsLibraryAndNeverSerializesSession(t *testing.T) {
	m := profileFixture(t)
	loginProfileFixture(t, m, profileA, "synthetic-secret-A")
	if err := m.switchAccount(""); err != nil {
		t.Fatal(err)
	}
	loginProfileFixture(t, m, profileB, "synthetic-secret-B")
	if err := m.forgetAccount(profileB); err == nil {
		t.Fatal("forgot active account without logout")
	}
	s := &server{accounts: m}
	get := httptest.NewRecorder()
	s.account(get, httptest.NewRequest("GET", "/api/v1/account", nil))
	if get.Code != 200 || strings.Contains(get.Body.String(), "synthetic-secret") || strings.Contains(get.Body.String(), "sessionid") {
		t.Fatal("account status leaked credentials")
	}
	var data struct {
		Data accountStatus `json:"data"`
	}
	if json.Unmarshal(get.Body.Bytes(), &data) != nil || !data.Data.ProfilesSupported || len(data.Data.Profiles) != 2 || !data.Data.Profiles[0].Active {
		t.Fatal("profile contract invalid")
	}
	bad := httptest.NewRecorder()
	s.account(bad, httptest.NewRequest("POST", "/api/v1/account/switch", strings.NewReader("{}")))
	if bad.Code != 400 || m.status().Profile.UID != profileB {
		t.Fatal("missing uid switched account")
	}
	if err := m.forgetAccount(profileA); err != nil {
		t.Fatal(err)
	}
	if len(m.status().Profiles) != 1 {
		t.Fatal("forgotten profile still listed")
	}
	raw, err := os.ReadFile(filepath.Join(m.dir, "account.json"))
	if err != nil || bytes.Contains(raw, []byte("synthetic-secret-A")) {
		t.Fatal("forgotten credentials persisted")
	}
	if _, err = os.Stat(filepath.Join(m.dir, "accounts", profileA)); err != nil {
		t.Fatal("account library was deleted")
	}
}

func TestSwitchPersistenceFailureDoesNotReplaceActiveOwner(t *testing.T) {
	m := profileFixture(t)
	loginProfileFixture(t, m, profileA, "synthetic-A")
	if err := m.switchAccount(""); err != nil {
		t.Fatal(err)
	}
	loginProfileFixture(t, m, profileB, "synthetic-B")
	old, store, generation := m.disk.Profile.UID, m.store, m.generation
	path := filepath.Join(m.dir, "account.json")
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(path, 0700); err != nil {
		t.Fatal(err)
	}
	if err := m.switchAccount(profileA); err == nil {
		t.Fatal("switch unexpectedly committed")
	}
	if m.disk.Profile.UID != old || m.generation != generation || m.store != store {
		t.Fatal("failed disk transaction changed active owner")
	}
}
