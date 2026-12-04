//go:build !windows

package main

import (
	"errors"
	"os"
)

type pidCoreParent int

func (p pidCoreParent) alive() bool { return os.Getppid() == int(p) }
func (p pidCoreParent) close()      {}

func openCoreParent(pid int) (coreParent, error) {
	if pid <= 0 {
		return nil, nil
	}
	p := pidCoreParent(pid)
	if !p.alive() {
		return nil, errors.New("host process has stopped")
	}
	return p, nil
}
