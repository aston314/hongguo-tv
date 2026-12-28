package main

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"time"
)

type followAttempt struct {
	Enabled bool  `json:"enabled"`
	At      int64 `json:"at"`
}

// A tiny per-account journal prevents retries of ambiguous non-idempotent POSTs
// even across process restart. It stores no credentials and never uploads.
func readFollowAttempts(path string) (map[string]followAttempt, error) {
	if stat, err := os.Stat(path); err == nil && stat.Size() > 64*1024 {
		return nil, errors.New("追更待确认记录异常")
	}
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return map[string]followAttempt{}, nil
	}
	if err != nil {
		return nil, err
	}
	var rows map[string]followAttempt
	if json.Unmarshal(b, &rows) != nil || rows == nil || len(rows) > 128 {
		return nil, errors.New("追更待确认记录异常，未覆盖")
	}
	for id, attempt := range rows {
		if !validID(id) || attempt.At <= 0 {
			return nil, errors.New("追更待确认记录异常，未覆盖")
		}
	}
	return rows, nil
}

func (m *accountManager) changeFollow(ctx context.Context, id string, enabled bool) error {
	if !validID(id) {
		return errors.New("追更项目无效")
	}
	m.followMu.Lock()
	defer m.followMu.Unlock()
	c, g, e := m.listClient(true)
	if e != nil {
		return e
	}
	if !validID(c.uid) || !hasAccountCredentials(c.session) {
		return errListLogin
	}
	dir := filepath.Dir(m.notificationPath(c.uid))
	if e = os.MkdirAll(dir, 0700); e != nil {
		return e
	}
	file := filepath.Join(dir, "follow-attempts.json")
	entries, e := readFollowAttempts(file)
	if e != nil {
		return e
	}
	ctx, cancel := context.WithTimeout(ctx, 40*time.Second)
	defer cancel()
	observed, known := c.followMembership(ctx, id)
	if !m.sameGeneration(g) {
		return errAccountChanged
	}
	if pending, exists := entries[id]; exists {
		if known && observed == pending.Enabled {
			delete(entries, id)
			if e = atomicPrivateJSON(file, entries); e != nil {
				return e
			}
			if observed == enabled {
				return nil
			}
			// A different intent requires another deliberate click, not a new write during reconciliation.
			return errors.New("已核对原追更操作，请再次选择目标状态")
		}
		if known && time.Now().UnixMilli()-pending.At > 120000 {
			delete(entries, id)
			if e = atomicPrivateJSON(file, entries); e != nil {
				return e
			}
			return errors.New("已核对手机追更状态未变化，请再次选择")
		}
		return errFollowUnconfirmed
	}
	if known && observed == enabled {
		return nil
	}
	if e = ctx.Err(); e != nil {
		return e
	}
	if len(entries) >= 128 {
		return errors.New("追更待确认操作较多，请稍后核对")
	}
	entries[id] = followAttempt{Enabled: enabled, At: time.Now().UnixMilli()}
	if e = atomicPrivateJSON(file, entries); e != nil {
		return e
	}
	if !m.sameGeneration(g) {
		return errAccountChanged
	}
	e = c.SetFollowUpdate(ctx, id, enabled)
	if errors.Is(e, errFollowRejected) {
		delete(entries, id)
		_ = atomicPrivateJSON(file, entries)
		return e
	}
	if !m.sameGeneration(g) {
		return errAccountChanged
	}
	observed, known = c.followMembership(ctx, id)
	if !m.sameGeneration(g) {
		return errAccountChanged
	}
	if known && observed == enabled {
		delete(entries, id)
		if e = atomicPrivateJSON(file, entries); e != nil {
			return e
		}
		return nil
	}
	return errFollowUnconfirmed
}
