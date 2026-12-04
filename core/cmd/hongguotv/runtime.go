package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"
)

// Android obtains the address only from its own child's stdout, then checks
// instance_id and the compiled version over HTTP before opening the WebView.
func coreListener(port int, instanceID string, ready io.Writer) (net.Listener, error) {
	if port < 0 || port > 65535 || strings.ContainsAny(instanceID, " \t\r\n") {
		return nil, errors.New("invalid local runtime configuration")
	}
	listener, err := net.Listen("tcp4", "127.0.0.1:"+strconv.Itoa(port))
	if err != nil {
		return nil, err
	}
	if instanceID != "" {
		_, err = fmt.Fprintf(ready, "HONGGUO_TV_READY %d %s\n", listener.Addr().(*net.TCPAddr).Port, instanceID)
		if err != nil {
			listener.Close()
			return nil, err
		}
	}
	return listener, nil
}

func watchParent(ctx context.Context, expectedPID int, interval time.Duration, parentPID func() int, cancel context.CancelFunc) {
	if expectedPID <= 0 {
		return
	}
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		if parentPID() != expectedPID {
			cancel()
			return
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func serveLocalCore(ctx context.Context, port int, instanceID string, parentPID int, handler http.Handler) error {
	// Acquire the host identity before publishing readiness. On Windows the
	// creation-time parent PID remains unchanged after that process exits.
	parent, err := openCoreParent(parentPID)
	if err != nil {
		return err
	}
	runtimeCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	if parent != nil {
		go func() {
			defer parent.close()
			watchParent(runtimeCtx, parentPID, time.Second, func() int {
				if parent.alive() {
					return parentPID
				}
				return 0
			}, cancel)
		}()
	}
	listener, err := coreListener(port, instanceID, os.Stdout)
	if err != nil {
		return err
	}
	defer listener.Close()
	log.Printf("hongguo-tv core %s listening on %s", version, listener.Addr())
	httpServer := &http.Server{Handler: handler, ReadHeaderTimeout: 10 * time.Second}
	go func() {
		<-runtimeCtx.Done()
		// Closing also cancels media requests before the child exits.
		httpServer.Close()
	}()
	err = httpServer.Serve(listener)
	if errors.Is(err, http.ErrServerClosed) {
		return nil
	}
	return err
}
