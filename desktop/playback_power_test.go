package main

import (
	"sync"
	"testing"
	"time"
)

type fakePlaybackPowerBackend struct {
	mu       sync.Mutex
	eligible bool
	calls    []bool
}

func (b *fakePlaybackPowerBackend) WindowEligible() bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.eligible
}

func (b *fakePlaybackPowerBackend) setEligible(value bool) {
	b.mu.Lock()
	b.eligible = value
	b.mu.Unlock()
}

func (b *fakePlaybackPowerBackend) ApplyExecutionState(active bool) bool {
	b.mu.Lock()
	b.calls = append(b.calls, active)
	b.mu.Unlock()
	return true
}

func (b *fakePlaybackPowerBackend) lastCall() bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	if len(b.calls) == 0 {
		return false
	}
	return b.calls[len(b.calls)-1]
}

func (b *fakePlaybackPowerBackend) callSnapshot() []bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return append([]bool(nil), b.calls...)
}

func waitForPlaybackPower(t *testing.T, backend *fakePlaybackPowerBackend, want bool) {
	t.Helper()
	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) {
		if backend.lastCall() == want {
			return
		}
		time.Sleep(2 * time.Millisecond)
	}
	t.Fatalf("execution state did not become %t; calls=%v", want, backend.callSnapshot())
}

func TestPlaybackPowerRequiresIntentEligibilityAndFreshLease(t *testing.T) {
	backend := &fakePlaybackPowerBackend{eligible: true}
	controller := newPlaybackPowerController(backend, time.Now, 70*time.Millisecond, 3*time.Millisecond)
	t.Cleanup(controller.stop)

	controller.setIntent(true)
	waitForPlaybackPower(t, backend, true)

	backend.setEligible(false)
	waitForPlaybackPower(t, backend, false)

	backend.setEligible(true)
	controller.setIntent(true)
	waitForPlaybackPower(t, backend, true)

	waitForPlaybackPower(t, backend, false)
	controller.setIntent(false)
	if got := backend.lastCall(); got {
		t.Fatalf("explicit release left execution state active; calls=%v", backend.callSnapshot())
	}
}

func TestPlaybackPowerHeartbeatRenewsUntilStop(t *testing.T) {
	backend := &fakePlaybackPowerBackend{eligible: true}
	controller := newPlaybackPowerController(backend, time.Now, 60*time.Millisecond, 3*time.Millisecond)

	controller.setIntent(true)
	waitForPlaybackPower(t, backend, true)
	for i := 0; i < 5; i++ {
		time.Sleep(25 * time.Millisecond)
		controller.setIntent(true)
	}
	if got := backend.lastCall(); !got {
		t.Fatalf("renewed playback lost execution state; calls=%v", backend.callSnapshot())
	}

	controller.stop()
	if got := backend.lastCall(); got {
		t.Fatalf("stop left execution state active; calls=%v", backend.callSnapshot())
	}
	controller.setIntent(true)
	time.Sleep(15 * time.Millisecond)
	if got := backend.lastCall(); got {
		t.Fatalf("intent after stop reacquired execution state; calls=%v", backend.callSnapshot())
	}
}

func TestPlaybackPowerRegainsStateAfterTemporaryIneligibility(t *testing.T) {
	backend := &fakePlaybackPowerBackend{eligible: false}
	controller := newPlaybackPowerController(backend, time.Now, 100*time.Millisecond, 3*time.Millisecond)
	t.Cleanup(controller.stop)

	controller.setIntent(true)
	time.Sleep(15 * time.Millisecond)
	if got := backend.lastCall(); got {
		t.Fatalf("ineligible window acquired execution state; calls=%v", backend.callSnapshot())
	}
	backend.setEligible(true)
	waitForPlaybackPower(t, backend, true)
	backend.setEligible(false)
	waitForPlaybackPower(t, backend, false)
	backend.setEligible(true)
	waitForPlaybackPower(t, backend, true)
}
