//go:build windows

package main

import (
	"os"
	"sync/atomic"
	"time"
	"unsafe"
)

var desktopContentGeneration atomic.Uint64

func desktopRefreshWindowContent() {
	generation := desktopContentGeneration.Add(1)
	hwnd := miniWindowHandle()
	if hwnd == 0 {
		return
	}
	desktopRefreshNativeContent(hwnd)
	// A maximised placement can finish its non-client recalculation after the
	// fullscreen call. Re-read once after it settles; never replay saved bounds
	// over a newer fullscreen/mini transition or poll throughout playback.
	time.AfterFunc(150*time.Millisecond, func() {
		if desktopContentGeneration.Load() == generation {
			desktopRefreshNativeContent(hwnd)
		}
	})
}

func desktopRefreshNativeContent(hwnd uintptr) bool {
	var pid uint32
	miniGetPID.Call(hwnd, uintptr(unsafe.Pointer(&pid)))
	if pid != uint32(os.Getpid()) {
		return false
	}
	iconic, _, _ := miniUser32.NewProc("IsIconic").Call(hwnd)
	if iconic != 0 {
		return false
	}
	var client miniNativeRect
	ok, _, _ := miniGetClientRect.Call(hwnd, uintptr(unsafe.Pointer(&client)))
	w, h := client.Right-client.Left, client.Bottom-client.Top
	if ok == 0 || w <= 0 || h <= 0 {
		return false
	}
	kind := uintptr(0) // SIZE_RESTORED
	if zoomed, _, _ := miniUser32.NewProc("IsZoomed").Call(hwnd); zoomed != 0 {
		kind = 2 // SIZE_MAXIMIZED
	}
	// Deliver on the owning UI thread. Wails handles WM_SIZE by calling
	// Chromium.Resize(), which reads GetClientRect and updates WebView2 bounds.
	// This changes neither window placement, focus nor the loaded media page.
	var answer uintptr
	ok, _, _ = miniUser32.NewProc("SendMessageTimeoutW").Call(hwnd, 0x0005, kind,
		uintptr(uint32(uint16(w))|uint32(uint16(h))<<16), 0x0023, 250, uintptr(unsafe.Pointer(&answer)))
	return ok != 0
}
