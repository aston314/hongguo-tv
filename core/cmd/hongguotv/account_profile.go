package main

import (
	"context"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
	"unicode"
)

var placeholderAccountName = regexp.MustCompile(`^用户[0-9]{5,}$`)

func accountNamePlaceholder(name string) bool {
	return name == "" || name == "红果用户" || placeholderAccountName.MatchString(name)
}

func accountDisplayName(value any) string {
	raw, _ := value.(string)
	name := strings.TrimSpace(strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return -1
		}
		return r
	}, raw))
	if len([]rune(name)) > 128 {
		return ""
	}
	return name
}

func accountAvatarURL(value any) string {
	text := strings.TrimSpace(asString(value))
	u, err := url.Parse(text)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || strings.ContainsAny(text, "\\\r\n\t ") || len(text) > 4096 {
		return ""
	}
	return text
}

// These endpoints supply display metadata only. They never authenticate a
// session or replace the Passport UID used for account/library ownership.
func extractAccountProfile(payload map[string]any, uid string) accountProfile {
	data := passportData(payload)
	ugc, _ := asMap(data["ugc_user"])
	user, _ := asMap(data["user_info"])
	ugcBase, _ := asMap(ugc["base_info"])
	userBase, _ := asMap(user["base_info"])
	profile, _ := asMap(data["profile"])
	author, _ := asMap(data["author_info"])
	candidates := []map[string]any{ugcBase, userBase, user, profile, author, data}
	for _, candidate := range append([]map[string]any{ugc}, candidates...) {
		for _, key := range []string{"user_id_str", "user_id"} {
			if value, exists := candidate[key]; exists && asString(value) != uid {
				return accountProfile{}
			}
		}
	}
	var result accountProfile
	for _, candidate := range candidates {
		for _, key := range []string{"user_name", "screen_name", "name", "nickname"} {
			name := accountDisplayName(candidate[key])
			if name != "" && (result.Name == "" || accountNamePlaceholder(result.Name) && !accountNamePlaceholder(name)) {
				result.Name = name
			}
		}
		for _, key := range []string{"user_avatar", "expand_user_avatar", "avatar_url", "expand_avatar_url", "avatar"} {
			if result.Avatar == "" {
				result.Avatar = accountAvatarURL(candidate[key])
			}
		}
	}
	return result
}

func mergeAccountProfile(current, incoming accountProfile) accountProfile {
	if incoming.Name != "" && (!accountNamePlaceholder(incoming.Name) || accountNamePlaceholder(current.Name)) {
		current.Name = incoming.Name
	}
	if incoming.Avatar != "" {
		current.Avatar = incoming.Avatar
	}
	return current
}

func (m *accountManager) signalProfileRefresh() {
	select {
	case m.profileWake <- struct{}{}:
	default:
	}
}

func (m *accountManager) runProfileRefresh(ctx context.Context) {
	for {
		select {
		case <-ctx.Done():
			return
		case <-m.profileWake:
			m.refreshAccountProfile(ctx)
		}
	}
}

func (m *accountManager) refreshAccountProfile(parent context.Context) {
	m.mu.Lock()
	if m.disk.Profile == nil || !hasAccountCredentials(m.disk.Session) || !m.disk.Session.Registered {
		m.mu.Unlock()
		return
	}
	g, uid := m.generation, m.disk.Profile.UID
	client := m.newClient(cloneAccountSession(m.disk.Session))
	client.uid = uid
	ctx, cancel := context.WithTimeout(parent, 8*time.Second)
	m.cancelProfile = cancel
	m.mu.Unlock()
	defer func() {
		cancel()
		m.mu.Lock()
		if g == m.generation {
			m.cancelProfile = nil
		}
		m.mu.Unlock()
	}()
	var incoming accountProfile
	for _, path := range []string{"/reading/user/info/v1/", "/reading/user/profile/get/v"} {
		if ctx.Err() != nil {
			break
		}
		query := url.Values{}
		if path == "/reading/user/profile/get/v" {
			query.Set("target_user_id", uid)
			query.Set("user_id", uid)
		}
		requestCtx, requestCancel := context.WithTimeout(ctx, 4*time.Second)
		payload, err := client.cloudJSON(requestCtx, path, http.MethodGet, query, nil)
		requestCancel()
		if err == nil {
			additional := extractAccountProfile(payload, uid)
			if !accountNamePlaceholder(incoming.Name) {
				additional.Name = ""
			}
			if incoming.Avatar != "" {
				additional.Avatar = ""
			}
			incoming = mergeAccountProfile(incoming, additional)
		}
		if !accountNamePlaceholder(incoming.Name) && incoming.Avatar != "" {
			break
		}
	}
	if parent.Err() != nil {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if g != m.generation || m.disk.Profile == nil || m.disk.Profile.UID != uid {
		return
	}
	updated := mergeAccountProfile(*m.disk.Profile, incoming)
	if updated == *m.disk.Profile {
		return
	}
	disk := m.disk
	disk.Profile = &updated
	// Preserve the current session, including any newer sync-refreshed cookies.
	// A failed optional profile save must not disturb login or cloud state.
	if m.saveDisk(disk) == nil {
		m.disk = disk
	}
}
