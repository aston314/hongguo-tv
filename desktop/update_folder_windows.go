//go:build windows

package main

import (
	"runtime"

	"golang.org/x/sys/windows"
)

// ShellExecute asks Explorer to open the folder visibly. Unlike launching
// explorer.exe with HideWindow and interpreting its process exit code, it
// reports whether the shell accepted the operation (not whether a window was observed).
func desktopOpenUpdateDirectory(directory string) error {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	if err := windows.CoInitializeEx(0, windows.COINIT_APARTMENTTHREADED); err != nil && err != windows.Errno(windows.S_FALSE) {
		return err
	}
	defer windows.CoUninitialize()
	verb, err := windows.UTF16PtrFromString("open")
	if err != nil {
		return err
	}
	folder, err := windows.UTF16PtrFromString(directory)
	if err != nil {
		return err
	}
	return windows.ShellExecute(0, verb, folder, nil, nil, windows.SW_SHOWNORMAL)
}
