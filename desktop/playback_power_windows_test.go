//go:build windows

package main

import (
	"sync"
	"testing"
	"time"

	"golang.org/x/sys/windows"
)

type threadRecordingPlaybackPowerBackend struct {
	mu    sync.Mutex
	ids   map[uint32]struct{}
	calls []bool
}

func (b *threadRecordingPlaybackPowerBackend) WindowEligible() bool { return true }

func (b *threadRecordingPlaybackPowerBackend) ApplyExecutionState(active bool) bool {
	b.mu.Lock()
	if b.ids == nil {
		b.ids = make(map[uint32]struct{})
	}
	b.ids[windows.GetCurrentThreadId()] = struct{}{}
	b.calls = append(b.calls, active)
	b.mu.Unlock()
	return true
}

func (b *threadRecordingPlaybackPowerBackend) snapshot() (int, []bool) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return len(b.ids), append([]bool(nil), b.calls...)
}

func TestPlaybackPowerUsesOneOSThreadForAcquireAndRelease(t *testing.T) {
	backend := &threadRecordingPlaybackPowerBackend{}
	controller := newPlaybackPowerController(backend, time.Now, 50*time.Millisecond, 2*time.Millisecond)
	controller.setIntent(true)
	deadline := time.Now().Add(time.Second)
	for {
		_, calls := backend.snapshot()
		if len(calls) > 1 && calls[len(calls)-1] {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("execution state never acquired; calls=%v", calls)
		}
		time.Sleep(2 * time.Millisecond)
	}
	controller.setIntent(false)
	deadline = time.Now().Add(time.Second)
	for {
		_, calls := backend.snapshot()
		if len(calls) > 2 && !calls[len(calls)-1] {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("execution state never released; calls=%v", calls)
		}
		time.Sleep(2 * time.Millisecond)
	}
	controller.stop()
	if count, calls := backend.snapshot(); count != 1 {
		t.Fatalf("execution state used %d OS threads; calls=%v", count, calls)
	}
}
