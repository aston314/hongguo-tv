//go:build windows

package main

import (
	"os"
	"runtime"
	"syscall"
	"unsafe"
)

var cacheLockFileEx = syscall.NewLazyDLL("kernel32.dll").NewProc("LockFileEx")

// A nonblocking exclusive byte-range lock remains owned by the core's handle.
// Windows releases it when the process exits, including abnormal termination.
func lockMediaCacheLease(file *os.File) error {
	var overlapped syscall.Overlapped
	const lockFailImmediately = 1
	const lockExclusive = 2
	result, _, err := cacheLockFileEx.Call(file.Fd(), lockFailImmediately|lockExclusive, 0, 1, 0, uintptr(unsafe.Pointer(&overlapped)))
	runtime.KeepAlive(file)
	if result == 0 {
		return err
	}
	return nil
}
