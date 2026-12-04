//go:build windows

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"runtime"
	"sync"
	"testing"
	"time"
	"unsafe"

	"github.com/wailsapp/wails/v2"
	"github.com/wailsapp/wails/v2/pkg/options/assetserver"
	wruntime "github.com/wailsapp/wails/v2/pkg/runtime"
	"golang.org/x/sys/windows"
)

// Runs the actual Wails/WebView2 window in isolation from the go test runner.
// It uses a local fixture and no core, account, network source or codec.
func TestWindowsWebViewWindowTransitions(t *testing.T) {
	if os.Getenv("HONGGUO_WINDOWS_WEBVIEW_TEST") != "1" {
		t.Skip("set HONGGUO_WINDOWS_WEBVIEW_TEST=1 on an interactive Windows runner")
	}
	if os.Getenv("HONGGUO_WINDOW_TEST_CHILD") != "1" {
		ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
		defer cancel()
		executable, _ := os.Executable()
		cmd := exec.CommandContext(ctx, executable, "-test.run=^TestWindowsWebViewWindowTransitions$", "-test.v")
		cmd.Env = append(os.Environ(), "HONGGUO_WINDOW_TEST_CHILD=1")
		output, err := cmd.CombinedOutput()
		t.Log(string(output))
		if err != nil {
			t.Fatalf("native WebView2 window probe: %v (timeout: %v)", err, ctx.Err())
		}
		return
	}
	if err := testWindowsWebViewTransitions(); err != nil {
		t.Fatal(err)
	}
}

type windowContentReport struct {
	Width, Height, DPR, Bottom, SidebarBottom float64
	Generation, Playing, Time                 float64
}

func testWindowsWebViewTransitions() error {
	// Tests execute on a testing goroutine, rather than the main goroutine
	// on which WebView2 initialises COM during package init.
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	if err := windows.CoInitializeEx(0, windows.COINIT_APARTMENTTHREADED); err != nil && err != windows.Errno(windows.S_FALSE) {
		return err
	}
	defer windows.CoUninitialize()
	data, err := os.MkdirTemp("", "hongguo-window-test-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(data)
	app := &desktopApp{}
	reports := make(chan windowContentReport, 8)
	opts := desktopOptions(app, data)
	opts.OnStartup = nil
	opts.OnShutdown, opts.OnBeforeClose, opts.SingleInstanceLock = nil, nil, nil
	opts.AssetServer = &assetserver.Options{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/report" && r.Method == http.MethodPost {
			var report windowContentReport
			if json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&report) == nil {
				select {
				case reports <- report:
				default:
				}
			}
			w.WriteHeader(http.StatusNoContent)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		fmt.Fprint(w, `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;overflow:hidden;background:#111;color:white}
.app-shell{width:100vw;height:100vh;position:relative}
#bottom{position:absolute;bottom:16px;left:100px;height:40px}
#settings{position:absolute;bottom:16px;left:16px;height:40px}
video{width:100%;height:100%}</style></head><body><div class="app-shell">
<video id="video" autoplay muted playsinline></video><button id="bottom">Playback controls</button>
<button id="settings">Settings</button></div><script>
window.fixtureGeneration=Date.now();
var canvas=document.createElement('canvas');canvas.width=160;canvas.height=90;
var drawing=canvas.getContext('2d');setInterval(function(){drawing.fillStyle='red';drawing.fillRect(0,0,160,90)},100);
document.getElementById('video').srcObject=canvas.captureStream(10);
document.getElementById('video').play();
</script></body></html>`)
	})}
	finished := make(chan error, 1)
	var once sync.Once
	opts.OnDomReady = func(ctx context.Context) {
		once.Do(func() {
			app.ctx = ctx
			go func() {
				finished <- checkWindowsWebViewTransitions(app, reports)
				wruntime.Quit(ctx)
			}()
		})
	}
	if err := wails.Run(opts); err != nil {
		return err
	}
	select {
	case err := <-finished:
		return err
	default:
		return fmt.Errorf("window closed before completing validation")
	}
}

func checkWindowsWebViewTransitions(app *desktopApp, reports <-chan windowContentReport) error {
	var initialGeneration, previousTime float64
	measure := func(label string) error {
		// Includes the bounded follow-up resize, plus asynchronous WebView layout.
		time.Sleep(250 * time.Millisecond)
		hwnd := miniWindowHandle()
		var client miniNativeRect
		ok, _, _ := miniGetClientRect.Call(hwnd, uintptr(unsafe.Pointer(&client)))
		if ok == 0 {
			return fmt.Errorf("%s: client rect unavailable", label)
		}
		wruntime.WindowExecJS(app.ctx, `(function(){var v=document.getElementById('video');fetch('/report',{method:'POST',body:JSON.stringify({
Width:innerWidth,Height:innerHeight,DPR:devicePixelRatio,Bottom:document.getElementById('bottom').getBoundingClientRect().bottom,
SidebarBottom:document.getElementById('settings').getBoundingClientRect().bottom,Generation:fixtureGeneration,
Playing:(!v.paused&&v.readyState>=2)?1:0,Time:v.currentTime})})})()`)
		select {
		case r := <-reports:
			near := func(a, b float64) bool { return a-b < 3 && b-a < 3 }
			if r.DPR <= 0 || !near(r.Width*r.DPR, float64(client.Right-client.Left)) || !near(r.Height*r.DPR, float64(client.Bottom-client.Top)) {
				return fmt.Errorf("%s: WebView=%gx%g DPR=%g; native=%dx%d", label, r.Width, r.Height, r.DPR, client.Right-client.Left, client.Bottom-client.Top)
			}
			if r.Bottom > r.Height || r.SidebarBottom > r.Height || r.Playing != 1 || r.Time < previousTime {
				return fmt.Errorf("%s: cropped controls or interrupted media: %+v", label, r)
			}
			if initialGeneration == 0 {
				initialGeneration = r.Generation
			} else if r.Generation != initialGeneration {
				return fmt.Errorf("%s: document was reloaded", label)
			}
			previousTime = r.Time
			fmt.Printf("%s: viewport=%gx%g DPR=%g, controls visible, media playing at %.2fs\n", label, r.Width, r.Height, r.DPR, r.Time)
			return nil
		case <-time.After(8 * time.Second):
			return fmt.Errorf("%s: WebView report timed out", label)
		}
	}
	if err := measure("normal"); err != nil {
		return err
	}
	for i := 0; i < 3; i++ {
		wruntime.WindowMaximise(app.ctx)
		if err := measure("maximised"); err != nil {
			return err
		}
		app.SetFullscreen(true)
		if err := measure("fullscreen from maximised"); err != nil {
			return err
		}
		app.SetFullscreen(false)
		if err := measure("restored to maximised"); err != nil {
			return err
		}
		if !wruntime.WindowIsMaximised(app.ctx) {
			return fmt.Errorf("maximised placement was lost")
		}
		wruntime.WindowUnmaximise(app.ctx)
		app.SetFullscreen(true)
		app.SetFullscreen(false)
		if err := measure("normal after rapid fullscreen toggle"); err != nil {
			return err
		}
		var state miniPlayerWindowState
		if err := json.Unmarshal([]byte(app.SetMiniPlayerWithAspect(true, false, false, 16, 9)), &state); err != nil || !state.Active {
			return fmt.Errorf("mini mode failed: %+v, %v", state, err)
		}
		if err := measure("landscape mini"); err != nil {
			return err
		}
		app.UpdateMiniPlayerAspect(state.AspectSession, 9, 16)
		if err := measure("portrait mini"); err != nil {
			return err
		}
		app.SetMiniPlayer(false, false, false)
		if err := measure("restored from mini"); err != nil {
			return err
		}
	}
	return nil
}
