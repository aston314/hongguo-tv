package main

import (
	"errors"
)

// Only inactive profiles are stored in Saved. The active credentials remain at
// the original account.json fields for backwards compatibility. Both are
// committed atomically in the same private file; no secret is returned by HTTP.
const maxLocalAccountProfiles = 16

type savedAccount struct {
	Session     accountSession `json:"session"`
	Profile     accountProfile `json:"profile"`
	LoginMethod string         `json:"login_method,omitempty"`
}

type accountProfileSummary struct {
	accountProfile
	Active bool `json:"active"`
}

func validateSavedAccounts(d accountDisk) error {
	seen := map[string]bool{}
	if d.Profile != nil {
		seen[d.Profile.UID] = true
	}
	if len(d.Saved)+len(seen) > maxLocalAccountProfiles {
		return errors.New("本机账号记录数量超限")
	}
	for _, p := range d.Saved {
		uid := p.Profile.UID
		if !validID(uid) || seen[uid] || !hasAccountCredentials(p.Session) || !validID(p.Session.DeviceID) || !validID(p.Session.InstallID) {
			return errors.New("本机账号记录无效")
		}
		seen[uid] = true
	}
	return nil
}

func (m *accountManager) profilesLocked() []accountProfileSummary {
	result := make([]accountProfileSummary, 0, len(m.disk.Saved)+1)
	if m.disk.Profile != nil {
		result = append(result, accountProfileSummary{accountProfile: *m.disk.Profile, Active: true})
	}
	for _, p := range m.disk.Saved {
		result = append(result, accountProfileSummary{accountProfile: p.Profile})
	}
	return result
}

func savedWithout(profiles []savedAccount, uid string) []savedAccount {
	out := make([]savedAccount, 0, len(profiles))
	for _, p := range profiles {
		if p.Profile.UID != uid {
			out = append(out, p)
		}
	}
	return out
}

// Switching to guest never keeps authenticated credentials in the active
// session. A distinct anonymous identity avoids carrying account cookies,
// and newPassportDevice supplies the device profile before any login.
func newGuestAccountDisk(saved []savedAccount) (accountDisk, error) {
	device, err := newPassportDevice()
	if err != nil {
		return accountDisk{}, err
	}
	return accountDisk{Version: 1, Saved: saved, Session: accountSession{DeviceID: miniReelRandomID(), InstallID: miniReelRandomID(), Cookies: map[string]string{}, Device: device}}, nil
}

// The caller holds the account mutex. Cancel all old owner work and advance
// generation before exposing the new store, so late pulls, login attempts,
// lists, and mutations cannot write under the new account.
func (m *accountManager) installSwitchedAccountLocked(disk accountDisk, store *libraryStore) {
	m.generation++
	m.cancelQRLocked()
	m.qrLogin = nil
	if m.cancelSync != nil {
		m.cancelSync()
		m.cancelSync = nil
	}
	if m.cancelProfile != nil {
		m.cancelProfile()
		m.cancelProfile = nil
	}
	if m.login != nil && m.login.cancelRequest != nil {
		m.login.cancelRequest()
	}
	m.disk = disk
	m.store = store
	m.login = nil
	m.appCodeAllowed = false
	m.busy = false
	m.phase = "phone"
	m.lastError = ""
	m.smsState = ""
	// Retain the existing device-level SMS cooldown across account changes.
	m.syncing = false
	m.syncQueued = false
	m.syncError = ""
	m.lastSync = 0
	if disk.Profile != nil {
		m.phase = "logged_in"
		m.lastSync = storeCloudLastSync(store)
		m.signalSync()
		m.signalProfileRefresh()
	}
}

func (m *accountManager) switchAccount(uid string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	active := m.disk.Profile
	if uid != "" && !validID(uid) {
		return errors.New("账号身份无效")
	}
	if active != nil && uid == active.UID {
		return nil
	}
	if active == nil && uid == "" {
		return nil
	}

	// Work on a fresh slice until persistence succeeds. If the save fails,
	// active identity/session, pending operations and the store stay untouched.
	saved := savedWithout(m.disk.Saved, uid)
	if active != nil {
		saved = append(saved, savedAccount{Profile: *active, Session: cloneAccountSession(m.disk.Session), LoginMethod: m.disk.LoginMethod})
	}
	var disk accountDisk
	var store *libraryStore
	var err error
	if uid == "" {
		disk, err = newGuestAccountDisk(saved)
		store = m.guest
	} else {
		var selected *savedAccount
		for _, p := range m.disk.Saved {
			if p.Profile.UID == uid {
				candidate := p
				selected = &candidate
				break
			}
		}
		if selected == nil {
			return errors.New("该账号尚未保存在本机，请重新登录")
		}
		if !hasAccountCredentials(selected.Session) {
			return errors.New("账号会话凭证缺失，请重新登录")
		}
		profile := selected.Profile
		disk = accountDisk{Version: 1, Session: cloneAccountSession(selected.Session), Profile: &profile, LoginMethod: selected.LoginMethod, Saved: saved}
		store, err = m.accountLibrary(uid)
	}
	if err != nil {
		return err
	}
	if err = validateSavedAccounts(disk); err != nil {
		return err
	}
	if err = m.saveDisk(disk); err != nil {
		return err
	}
	m.installSwitchedAccountLocked(disk, store)
	return nil
}

func (m *accountManager) forgetAccount(uid string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if !validID(uid) {
		return errors.New("账号身份无效")
	}
	if m.disk.Profile != nil && m.disk.Profile.UID == uid {
		return errors.New("请首先退出或切换当前账号")
	}
	disk := m.disk
	disk.Saved = savedWithout(disk.Saved, uid)
	if len(disk.Saved) == len(m.disk.Saved) {
		return errors.New("本机没有该账号")
	}
	// Remove the inactive session credentials only. Keep its existing local
	// library and pending owner-scoped writes for a future fresh login.
	if err := m.saveDisk(disk); err != nil {
		return err
	}
	m.disk = disk
	return nil
}
