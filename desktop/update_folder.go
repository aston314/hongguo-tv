package main

import (
	"errors"
	"os"
	"path/filepath"
)

// Open only the directory containing the verified updater output, never the ZIP
// itself. An opener error must not discard an otherwise usable downloaded ZIP.
func (u *desktopUpdater) openReadyFolder(open func(string) error) {
	status := u.snapshot()
	if status.State != "ready" || status.File == "" {
		return
	}
	path, err := filepath.Abs(status.File)
	missing := false
	if err == nil {
		var info os.FileInfo
		info, err = os.Stat(path)
		missing = errors.Is(err, os.ErrNotExist)
		if err == nil && !info.Mode().IsRegular() {
			missing = true
			err = errors.New("update ZIP is not a regular file")
		}
	}
	if err == nil {
		err = open(filepath.Dir(path))
	}
	u.mu.Lock()
	defer u.mu.Unlock()
	// A newer update check/download may replace this status while Shell executes.
	if u.status.State != "ready" || u.status.File != status.File || u.status.LatestCode != status.LatestCode {
		return
	}
	if missing {
		u.status.State = "available"
		u.status.File = ""
		u.status.Downloaded = 0
		u.status.Message = "更新 ZIP 已不在原保存位置，可重新下载。"
	} else if err != nil {
		u.status.Message = "无法打开文件夹，请使用下方 ZIP 完整路径手动定位。"
	} else {
		u.status.Message = "更新 ZIP 已下载并校验，请退出应用后自行解压替换。"
	}
}
