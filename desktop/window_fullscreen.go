package main

import (
	"context"

	wruntime "github.com/wailsapp/wails/v2/pkg/runtime"
)

func setDesktopFullscreen(ctx context.Context, enabled bool) {
	if enabled {
		wruntime.WindowFullscreen(ctx)
	} else {
		wruntime.WindowUnfullscreen(ctx)
	}
	desktopRefreshWindowContent()
}
