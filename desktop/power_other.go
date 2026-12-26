//go:build !windows

package main

type noPlaybackPowerBackend struct{}

func newPlaybackPowerBackend() playbackPowerBackend { return noPlaybackPowerBackend{} }
func (noPlaybackPowerBackend) WindowEligible() bool { return false }
func (noPlaybackPowerBackend) ApplyExecutionState(bool) bool {
	return true
}
