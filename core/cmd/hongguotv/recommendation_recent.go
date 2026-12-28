package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"sync"
)

const recommendationRecentLimit = 540
const recommendationScopeLimit = 54

type recommendationRecentEntry struct {
	Scope string   `json:"scope"`
	IDs   []string `json:"ids"`
}

type recommendationRecentStore struct {
	mu      sync.Mutex
	file    string
	loaded  bool
	entries []recommendationRecentEntry
}

func recommendationScope(owner, channel string) string {
	if channel != "16" && channel != "36" && channel != "39" {
		return ""
	}
	if owner == "" {
		owner = "guest"
	} else {
		owner = "account:" + owner
	}
	return owner + ":" + channel
}

func recentIDs(ids []string) []string {
	seen := map[string]bool{}
	out := []string{}
	for i := len(ids) - 1; i >= 0 && len(out) < recommendationRecentLimit; i-- {
		id := ids[i]
		if !validID(id) || len(id) > 24 || seen[id] {
			continue
		}
		seen[id] = true
		out = append(out, id)
	}
	for i, j := 0, len(out)-1; i < j; i, j = i+1, j-1 {
		out[i], out[j] = out[j], out[i]
	}
	return out
}

func (s *recommendationRecentStore) loadLocked() {
	if s.loaded {
		return
	}
	s.loaded = true
	if info, err := os.Stat(s.file); err != nil || info.Size() > 1<<20 {
		return
	}
	data, err := os.ReadFile(s.file)
	if err != nil {
		return
	}
	var list []recommendationRecentEntry
	if json.Unmarshal(data, &list) != nil {
		return
	}
	if len(list) > recommendationScopeLimit {
		list = list[len(list)-recommendationScopeLimit:]
	}
	for _, entry := range list {
		if entry.Scope != "" && len(entry.Scope) <= 80 {
			entry.IDs = recentIDs(entry.IDs)
			s.entries = append(s.entries, entry)
		}
	}
}

func (s *recommendationRecentStore) filters(scope, shown string) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.loadLocked()
	ids := []string{}
	for _, entry := range s.entries {
		if entry.Scope == scope {
			ids = append(ids, entry.IDs...)
		}
	}
	ids = recentIDs(append(ids, strings.Split(shown, ",")...))
	if len(ids) > 200 {
		ids = ids[len(ids)-200:]
	}
	return strings.Join(ids, ",")
}

// Persist only precise series IDs. Keep the old scope even if an account switch
// occurs just after request completion; it can never populate the new owner.
func (s *recommendationRecentStore) filterAndRemember(scope string, items []Drama) []Drama {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.loadLocked()
	ids := []string{}
	for _, entry := range s.entries {
		if entry.Scope == scope {
			ids = append(ids, entry.IDs...)
		}
	}
	seen := map[string]bool{}
	for _, id := range ids {
		seen[id] = true
	}
	fresh := []Drama{}
	for _, item := range items {
		id := item.SeriesID
		if !validID(id) || len(id) > 24 || seen[id] {
			continue
		}
		seen[id] = true
		ids = append(ids, id)
		fresh = append(fresh, item)
	}
	if len(fresh) == 0 {
		return fresh
	}
	next := []recommendationRecentEntry{}
	for _, entry := range s.entries {
		if entry.Scope != scope {
			next = append(next, entry)
		}
	}
	next = append(next, recommendationRecentEntry{Scope: scope, IDs: recentIDs(ids)})
	if len(next) > recommendationScopeLimit {
		next = next[len(next)-recommendationScopeLimit:]
	}
	s.entries = next
	// The recommendation history is disposable metadata, not library/account
	// state. If disk is temporarily unwritable, keep the in-memory window.
	_ = atomicPrivateJSON(s.file, next)
	return fresh
}

func newRecommendationRecentStore(dir string) *recommendationRecentStore {
	return &recommendationRecentStore{file: filepath.Join(dir, "recommendation-recent.json")}
}
