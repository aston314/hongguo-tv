package main

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"

	wruntime "github.com/wailsapp/wails/v2/pkg/runtime"
)

const desktopCacheChild = "HongguoDesktop-media"
const desktopCacheMarker = ".hongguo-media-cache"

var desktopCacheSettingsMu sync.Mutex

type desktopMediaCachePreferences struct {
	Directory string   `json:"directory,omitempty"`
	Previous  []string `json:"previous,omitempty"`
}

func defaultDesktopMediaCache() (string, error) {
	base, err := os.UserCacheDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(base, "HongguoDesktop", "media"), nil
}

func readDesktopMediaCachePreferences(dataDir string) desktopMediaCachePreferences {
	var cfg desktopMediaCachePreferences
	b, err := os.ReadFile(filepath.Join(dataDir, "media-cache-settings.json"))
	if err == nil && len(b) <= 64*1024 {
		if json.Unmarshal(b, &cfg) != nil {
			cfg = desktopMediaCachePreferences{}
		}
	}
	if !validDesktopCacheDirectory(cfg.Directory) {
		cfg.Directory = ""
	}
	out := make([]string, 0, len(cfg.Previous))
	for _, dir := range cfg.Previous {
		if validDesktopCacheDirectory(dir) {
			out = append(out, dir)
		}
	}
	cfg.Previous = out
	return cfg
}

func validDesktopCacheDirectory(dir string) bool {
	if !filepath.IsAbs(dir) || filepath.Clean(dir) != dir {
		return false
	}
	return filepath.Base(dir) == desktopCacheChild || filepath.Base(dir) == "media" && filepath.Base(filepath.Dir(dir)) == "HongguoDesktop"
}

// Never silently recreate an unmounted volume or follow a replaced custom
// cache directory. The preference remains saved for the next valid startup.
func existingDesktopCustomCache(dir string) bool {
	info, err := os.Lstat(dir)
	if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return false
	}
	resolved, err := filepath.EvalSymlinks(dir)
	if err != nil || !strings.EqualFold(filepath.Clean(resolved), filepath.Clean(dir)) {
		return false
	}
	marker := filepath.Join(dir, desktopCacheMarker)
	info, err = os.Lstat(marker)
	if err != nil || !info.Mode().IsRegular() || info.Size() != int64(len("hongguo-desktop-media-v1\n")) {
		return false
	}
	data, err := os.ReadFile(marker)
	return err == nil && string(data) == "hongguo-desktop-media-v1\n"
}

func prepareDesktopCustomCache(parent string) (string, error) {
	if !filepath.IsAbs(parent) {
		return "", errors.New("请选择有效的本地文件夹")
	}
	canonical, err := filepath.EvalSymlinks(parent)
	if err != nil {
		return "", errors.New("文件夹不可用")
	}
	target := filepath.Join(canonical, desktopCacheChild)
	if err = os.Mkdir(target, 0700); err != nil && !os.IsExist(err) {
		return "", errors.New("无法创建媒体缓存文件夹")
	}
	info, err := os.Lstat(target)
	if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return "", errors.New("缓存目录不可用")
	}
	marker := filepath.Join(target, desktopCacheMarker)
	if existing, err := os.Lstat(marker); err == nil && existing.Mode().IsRegular() {
		b, readErr := os.ReadFile(marker)
		if readErr != nil || string(b) != "hongguo-desktop-media-v1\n" {
			return "", errors.New("该文件夹不是应用的媒体缓存目录")
		}
	} else {
		entries, readErr := os.ReadDir(target)
		if readErr != nil || len(entries) != 0 {
			return "", errors.New("同名文件夹已包含其他文件，请选择另一个位置")
		}
		if err = os.WriteFile(marker, []byte("hongguo-desktop-media-v1\n"), 0600); err != nil {
			return "", errors.New("无法标记应用缓存目录")
		}
	}
	// Verify the selected volume is actually writable without moving existing media.
	temp, err := os.CreateTemp(target, ".write-test-")
	if err != nil {
		return "", errors.New("所选位置不可写")
	}
	name := temp.Name()
	_ = temp.Close()
	_ = os.Remove(name)
	return target, nil
}

func writeDesktopMediaCachePreferences(dataDir string, cfg desktopMediaCachePreferences) error {
	if len(cfg.Previous) > 128 {
		return errors.New("缓存目录记录过多")
	}
	b, err := json.Marshal(cfg)
	if err != nil {
		return err
	}
	f, err := os.CreateTemp(dataDir, ".media-cache-settings-")
	if err != nil {
		return err
	}
	name := f.Name()
	defer os.Remove(name)
	if _, err = f.Write(b); err != nil {
		_ = f.Close()
		return err
	}
	if err = f.Close(); err != nil {
		return err
	}
	return os.Rename(name, filepath.Join(dataDir, "media-cache-settings.json"))
}

func updateDesktopMediaCachePreference(dataDir, dir, defaultDir string) error {
	desktopCacheSettingsMu.Lock()
	defer desktopCacheSettingsMu.Unlock()
	cfg := readDesktopMediaCachePreferences(dataDir)
	old := cfg.Directory
	if old == "" {
		old = defaultDir
	}
	current := dir
	if current == "" {
		current = defaultDir
	}
	if current == old {
		return nil
	}
	previous := append(append([]string{}, cfg.Previous...), old, defaultDir)
	seen := map[string]bool{current: true}
	cfg.Previous = nil
	for _, p := range previous {
		if validDesktopCacheDirectory(p) && !seen[p] {
			seen[p] = true
			cfg.Previous = append(cfg.Previous, p)
		}
	}
	cfg.Directory = dir
	return writeDesktopMediaCachePreferences(dataDir, cfg)
}

func desktopCacheStatus(dataDir string) map[string]any {
	cfg := readDesktopMediaCachePreferences(dataDir)
	fallback, err := defaultDesktopMediaCache()
	if err != nil {
		return map[string]any{"ok": false}
	}
	dir := cfg.Directory
	if dir == "" {
		dir = fallback
	}
	return map[string]any{"ok": true, "configured": dir, "default": fallback, "custom": cfg.Directory != ""}
}

func jsonCacheStatus(value map[string]any) string { b, _ := json.Marshal(value); return string(b) }

// The picker provides an absolute parent directory; an app-owned subdirectory
// keeps any other user files and the WebView/account profile outside cleanup.
func (a *desktopApp) GetMediaCacheSettings() string {
	dataDir, err := desktopDataDir()
	if err != nil {
		return jsonCacheStatus(map[string]any{"ok": false})
	}
	desktopCacheSettingsMu.Lock()
	defer desktopCacheSettingsMu.Unlock()
	return jsonCacheStatus(desktopCacheStatus(dataDir))
}
func (a *desktopApp) ChooseMediaCacheDirectory() string {
	dataDir, err := desktopDataDir()
	if err != nil {
		return jsonCacheStatus(map[string]any{"ok": false})
	}
	selected, err := wruntime.OpenDirectoryDialog(a.ctx, wruntime.OpenDialogOptions{Title: "选择视频缓存所在文件夹"})
	if err != nil {
		return jsonCacheStatus(map[string]any{"ok": false, "message": "无法打开目录选择器"})
	}
	if strings.TrimSpace(selected) == "" {
		return jsonCacheStatus(map[string]any{"ok": true, "cancelled": true})
	}
	target, err := prepareDesktopCustomCache(selected)
	if err != nil {
		return jsonCacheStatus(map[string]any{"ok": false, "message": err.Error()})
	}
	defaultDir, err := defaultDesktopMediaCache()
	if err != nil {
		return jsonCacheStatus(map[string]any{"ok": false})
	}
	if err = updateDesktopMediaCachePreference(dataDir, target, defaultDir); err != nil {
		return jsonCacheStatus(map[string]any{"ok": false, "message": "无法保存缓存目录设置"})
	}
	return a.GetMediaCacheSettings()
}
func (a *desktopApp) ResetMediaCacheDirectory() string {
	dataDir, err := desktopDataDir()
	if err != nil {
		return jsonCacheStatus(map[string]any{"ok": false})
	}
	defaultDir, err := defaultDesktopMediaCache()
	if err != nil {
		return jsonCacheStatus(map[string]any{"ok": false})
	}
	if err = updateDesktopMediaCachePreference(dataDir, "", defaultDir); err != nil {
		return jsonCacheStatus(map[string]any{"ok": false, "message": "无法保存缓存目录设置"})
	}
	return a.GetMediaCacheSettings()
}
