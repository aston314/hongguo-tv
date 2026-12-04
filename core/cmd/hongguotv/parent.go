package main

// A monitor owns one host identity for its lifetime, never a new process that
// happens to reuse the same PID. close is called by the monitoring goroutine.
type coreParent interface {
	alive() bool
	close()
}
