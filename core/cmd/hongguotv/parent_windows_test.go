//go:build windows

package main

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

// Use the real server lifecycle in a grandchild process: the process running
// this test must survive when the simulated desktop host is forcibly killed.
func TestWindowsParentHelper(t *testing.T) {
	switch os.Getenv("HONGGUO_PARENT_TEST") {
	case "core":
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		pid, _ := strconv.Atoi(os.Getenv("HONGGUO_PARENT_PID"))
		handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/stop" {
				cancel()
			}
			w.WriteHeader(http.StatusNoContent)
		})
		if err := serveLocalCore(ctx, 0, "parent-test", pid, handler); err != nil {
			t.Fatal(err)
		}
	case "host":
		executable, _ := os.Executable()
		child := exec.Command(executable, "-test.run=^TestWindowsParentHelper$")
		pid := os.Getpid()
		if os.Getenv("HONGGUO_PARENT_UNGUARDED") == "1" {
			pid = 0
		}
		child.Env = append(os.Environ(), "HONGGUO_PARENT_TEST=core", "HONGGUO_PARENT_PID="+strconv.Itoa(pid))
		child.Stdout, child.Stderr = os.Stdout, os.Stderr
		if err := child.Start(); err != nil {
			t.Fatal(err)
		}
		fmt.Printf("CHILD_PID %d\n", child.Process.Pid)
		// Normal desktop shutdown kills/reaps its core. TerminateProcess skips
		// this path, which is precisely where the old Getppid guard failed.
		_, _ = io.Copy(io.Discard, os.Stdin)
		_ = child.Process.Kill()
		_ = child.Wait()
	}
}

func TestWindowsCoreParentLifecycle(t *testing.T) {
	for _, mode := range []string{"force-kill", "normal-exit", "no-parent-guard"} {
		t.Run(mode, func(t *testing.T) {
			executable, _ := os.Executable()
			ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
			defer cancel()
			host := exec.CommandContext(ctx, executable, "-test.run=^TestWindowsParentHelper$")
			host.Env = append(os.Environ(), "HONGGUO_PARENT_TEST=host")
			if mode == "no-parent-guard" {
				host.Env = append(host.Env, "HONGGUO_PARENT_UNGUARDED=1")
			}
			stdin, _ := host.StdinPipe()
			stdout, _ := host.StdoutPipe()
			host.Stderr = os.Stderr
			if err := host.Start(); err != nil {
				t.Fatal(err)
			}
			defer func() { _ = host.Process.Kill(); _ = host.Wait() }()
			type ready struct{ pid, port int }
			started := make(chan ready, 1)
			go func() {
				scanner := bufio.NewScanner(stdout)
				var state ready
				for scanner.Scan() {
					line := scanner.Text()
					if strings.HasPrefix(line, "CHILD_PID ") {
						fmt.Sscanf(line, "CHILD_PID %d", &state.pid)
					} else if strings.HasPrefix(line, "HONGGUO_TV_READY ") {
						fmt.Sscanf(line, "HONGGUO_TV_READY %d", &state.port)
					}
					if state.pid != 0 && state.port != 0 {
						started <- state
						return
					}
				}
				started <- ready{}
			}()
			var child ready
			select {
			case child = <-started:
			case <-ctx.Done():
				t.Fatal("core readiness timed out")
			}
			if child.pid == 0 || child.port == 0 {
				t.Fatal("core did not start")
			}
			handle, err := syscall.OpenProcess(syscall.SYNCHRONIZE|syscall.PROCESS_TERMINATE, false, uint32(child.pid))
			if err != nil {
				t.Fatal(err)
			}
			defer syscall.CloseHandle(handle)
			defer syscall.TerminateProcess(handle, 1)
			client := &http.Client{Timeout: time.Second, Transport: &http.Transport{Proxy: nil}}
			defer client.CloseIdleConnections()
			url := fmt.Sprintf("http://127.0.0.1:%d", child.port)
			response, err := client.Get(url)
			if err != nil {
				t.Fatal(err)
			}
			response.Body.Close()
			if state, _ := syscall.WaitForSingleObject(handle, 200); state != syscall.WAIT_TIMEOUT {
				t.Fatal("core exited while its host was alive")
			}
			if mode == "normal-exit" {
				stdin.Close()
			} else {
				if err := host.Process.Kill(); err != nil {
					t.Fatal(err)
				}
			}
			if mode == "no-parent-guard" {
				if state, _ := syscall.WaitForSingleObject(handle, 1500); state != syscall.WAIT_TIMEOUT {
					t.Fatal("standalone core unexpectedly followed host lifetime")
				}
				response, err = client.Get(url + "/stop")
				if response != nil {
					response.Body.Close()
				}
			}
			if state, err := syscall.WaitForSingleObject(handle, 6000); err != nil || state != syscall.WAIT_OBJECT_0 {
				t.Fatalf("core remained alive after %s: %d, %v", mode, state, err)
			}
			address := fmt.Sprintf("127.0.0.1:%d", child.port)
			listener, err := net.Listen("tcp4", address)
			if err != nil {
				t.Fatalf("core did not release its listener: %v", err)
			}
			listener.Close()
			t.Logf("%s: core exited and released %s", mode, address)
		})
	}
}

func TestWindowsParentIdentity(t *testing.T) {
	parent, err := openCoreParent(os.Getppid())
	if err != nil {
		t.Fatal(err)
	}
	if !parent.alive() {
		t.Fatal("live parent considered stopped")
	}
	parent.close()
	if parent, err := openCoreParent(os.Getpid()); err == nil || parent != nil {
		t.Fatal("accepted a different process as the parent")
	}
	if parent, err := openCoreParent(0); err != nil || parent != nil {
		t.Fatal("standalone mode acquired a parent handle")
	}
}
