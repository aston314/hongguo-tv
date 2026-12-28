//go:build windows

package main

import (
	"os"
	"unsafe"

	"golang.org/x/sys/windows"
)

var desktopKernel32 = windows.NewLazySystemDLL("kernel32.dll")
var desktopUser32 = windows.NewLazySystemDLL("user32.dll")
var desktopSetThreadExecutionState = desktopKernel32.NewProc("SetThreadExecutionState")
var desktopGetForegroundWindow = desktopUser32.NewProc("GetForegroundWindow")
var desktopGetWindowThreadProcessID = desktopUser32.NewProc("GetWindowThreadProcessId")
var desktopIsWindowVisible = desktopUser32.NewProc("IsWindowVisible")
var desktopIsIconic = desktopUser32.NewProc("IsIconic")

type windowsPlaybackPowerBackend struct{}

func newPlaybackPowerBackend() playbackPowerBackend {
	return windowsPlaybackPowerBackend{}
}

func (windowsPlaybackPowerBackend) WindowEligible() bool {
	hwnd, _, _ := desktopGetForegroundWindow.Call()
	if hwnd == 0 {
		return false
	}
	var pid uint32
	desktopGetWindowThreadProcessID.Call(hwnd, uintptr(unsafe.Pointer(&pid)))
	if pid != uint32(os.Getpid()) {
		return false
	}
	visible, _, _ := desktopIsWindowVisible.Call(hwnd)
	if visible == 0 {
		return false
	}
	iconic, _, _ := desktopIsIconic.Call(hwnd)
	return iconic == 0
}

func (windowsPlaybackPowerBackend) ApplyExecutionState(active bool) bool {
	result, _, _ := desktopSetThreadExecutionState.Call(desktopExecutionFlags(active))
	return result != 0
}
