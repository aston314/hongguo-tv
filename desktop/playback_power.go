package main

import (
	"runtime"
	"sync"
	"time"
)

const (
	playbackPowerLease = 15 * time.Second
	playbackPowerPoll  = 250 * time.Millisecond
)

type playbackPowerBackend interface {
	WindowEligible() bool
	ApplyExecutionState(active bool) bool
}

type playbackPowerController struct {
	backend playbackPowerBackend
	now     func() time.Time
	lease   time.Duration
	poll    time.Duration

	mu        sync.Mutex
	until     time.Time
	stopped   bool
	wake      chan struct{}
	stopCh    chan struct{}
	done      chan struct{}
	startOnce sync.Once
	stopOnce  sync.Once
}

var desktopPlaybackPower = newPlaybackPowerController(newPlaybackPowerBackend(), time.Now, playbackPowerLease, playbackPowerPoll)

func newPlaybackPowerController(backend playbackPowerBackend, now func() time.Time, lease, poll time.Duration) *playbackPowerController {
	return &playbackPowerController{
		backend: backend, now: now, lease: lease, poll: poll,
		wake: make(chan struct{}, 1), stopCh: make(chan struct{}), done: make(chan struct{}),
	}
}

func desktopStartPlaybackAwake() {
	desktopPlaybackPower.start()
}

func desktopSetPlaybackAwake(active bool) {
	desktopPlaybackPower.setIntent(active)
}

func desktopStopPlaybackAwake() {
	desktopPlaybackPower.stop()
}

func (c *playbackPowerController) start() {
	c.startOnce.Do(func() { go c.run() })
}

func (c *playbackPowerController) setIntent(active bool) {
	c.start()
	c.mu.Lock()
	if c.stopped {
		c.mu.Unlock()
		return
	}
	if active {
		c.until = c.now().Add(c.lease)
	} else {
		c.until = time.Time{}
	}
	c.mu.Unlock()
	select {
	case c.wake <- struct{}{}:
	default:
	}
}

func (c *playbackPowerController) stop() {
	c.start()
	c.stopOnce.Do(func() {
		c.mu.Lock()
		c.stopped = true
		c.until = time.Time{}
		c.mu.Unlock()
		close(c.stopCh)
	})
	<-c.done
}

func (c *playbackPowerController) wanted(now time.Time) bool {
	c.mu.Lock()
	active := now.Before(c.until)
	c.mu.Unlock()
	return active && c.backend.WindowEligible()
}

func (c *playbackPowerController) reconcile(applied *bool) {
	want := c.wanted(c.now())
	if want == *applied {
		return
	}
	if c.backend.ApplyExecutionState(want) {
		*applied = want
	}
}

func (c *playbackPowerController) release(applied *bool) {
	for attempt := 0; attempt < 3 && *applied; attempt++ {
		if c.backend.ApplyExecutionState(false) {
			*applied = false
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func (c *playbackPowerController) run() {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	defer close(c.done)

	ticker := time.NewTicker(c.poll)
	defer ticker.Stop()
	applied := false
	_ = c.backend.ApplyExecutionState(false)
	c.reconcile(&applied)
	for {
		select {
		case <-c.stopCh:
			c.release(&applied)
			return
		case <-c.wake:
			c.reconcile(&applied)
		case <-ticker.C:
			c.reconcile(&applied)
		}
	}
}
