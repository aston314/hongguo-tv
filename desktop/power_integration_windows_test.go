//go:build windows

package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

type switchablePowerBackend struct {
	windowsPlaybackPowerBackend
	mu       sync.Mutex
	eligible bool
}

func (b *switchablePowerBackend) WindowEligible() bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.eligible
}

func (b *switchablePowerBackend) setEligible(value bool) {
	b.mu.Lock()
	b.eligible = value
	b.mu.Unlock()
}

func powercfgRequests(t *testing.T) string {
	t.Helper()
	output, err := exec.Command("powercfg.exe", "/requests").CombinedOutput()
	if err != nil {
		t.Fatalf("powercfg /requests: %v\n%s", err, output)
	}
	return string(output)
}

func waitForPowercfgRequest(t *testing.T, executable string, present bool) string {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for {
		output := powercfgRequests(t)
		found := strings.Contains(output, executable)
		if found == present {
			return output
		}
		if time.Now().After(deadline) {
			t.Fatalf("power request for %s present=%t, want %t\n%s", executable, found, present, output)
		}
		time.Sleep(100 * time.Millisecond)
	}
}

func TestPowercfgObservesAcquireAndRelease(t *testing.T) {
	if os.Getenv("HONGGUO_POWERCFG_INTEGRATION") != "1" {
		t.Skip("set HONGGUO_POWERCFG_INTEGRATION=1 for the non-disruptive power request check")
	}
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	executable = filepath.Base(executable)
	backend := &switchablePowerBackend{eligible: true}
	controller := newPlaybackPowerController(backend, time.Now, 5*time.Second, 20*time.Millisecond)
	controller.setIntent(true)
	active := waitForPowercfgRequest(t, executable, true)
	for _, section := range []string{"DISPLAY:", "SYSTEM:"} {
		index := strings.Index(active, section)
		if index < 0 || !strings.Contains(active[index:], executable) {
			t.Fatalf("%s does not contain %s:\n%s", section, executable, active)
		}
	}
	backend.setEligible(false)
	waitForPowercfgRequest(t, executable, false)
	backend.setEligible(true)
	waitForPowercfgRequest(t, executable, true)
	controller.stop()
	waitForPowercfgRequest(t, executable, false)
}
