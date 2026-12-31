//go:build !windows

package main

import (
	"os/exec"
	"runtime"
)

func desktopOpenUpdateDirectory(directory string) error {
	if runtime.GOOS == "linux" {
		return exec.Command("xdg-open", directory).Run()
	}
	return exec.Command("/usr/bin/open", directory).Run()
}
