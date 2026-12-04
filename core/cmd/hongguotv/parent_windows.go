//go:build windows

package main

import (
	"errors"
	"fmt"
	"os"
	"syscall"
)

type handleCoreParent syscall.Handle

func (p handleCoreParent) alive() bool {
	status, err := syscall.WaitForSingleObject(syscall.Handle(p), 0)
	return err == nil && status == syscall.WAIT_TIMEOUT
}
func (p handleCoreParent) close() { syscall.CloseHandle(syscall.Handle(p)) }

func openCoreParent(pid int) (coreParent, error) {
	if pid <= 0 {
		return nil, nil
	}
	if os.Getppid() != pid {
		return nil, errors.New("host process identity mismatch")
	}
	// Holding this non-inheritable handle keeps the original process object
	// identifiable after exit. Query access also lets us reject PID reuse before
	// this handle was acquired (the parent must predate this child).
	handle, err := syscall.OpenProcess(syscall.SYNCHRONIZE|0x1000, false, uint32(pid)) // PROCESS_QUERY_LIMITED_INFORMATION
	if err != nil {
		return nil, fmt.Errorf("cannot monitor host process: %w", err)
	}
	p := handleCoreParent(handle)
	var parentCreated, childCreated, exited, kernel, user syscall.Filetime
	current, currentErr := syscall.GetCurrentProcess()
	parentErr := syscall.GetProcessTimes(handle, &parentCreated, &exited, &kernel, &user)
	childErr := currentErr
	if childErr == nil {
		childErr = syscall.GetProcessTimes(current, &childCreated, &exited, &kernel, &user)
	}
	if parentErr != nil || childErr != nil || parentCreated.Nanoseconds() > childCreated.Nanoseconds() || !p.alive() {
		p.close()
		return nil, errors.New("host process has stopped or changed")
	}
	return p, nil
}
