package main

import (
	"os"
	"path/filepath"
	"strings"
)

// The startup page and native WebView host use the same translations; the
// preference itself remains the WebView's persisted hongguo-tv-locale value.
var desktopHostMessages = map[string][2]string{
	"红果短剧":        {"紅果短劇", "Hongguoショートドラマ"},
	"正在启动红果短剧...": {"正在啟動紅果短劇…", "Hongguoショートドラマを起動中…"},
	"重试":          {"重試", "再試行"},
	"启动状态读取失败，请重试。":            {"無法讀取啟動狀態，請重試。", "起動状態を取得できません。再試行してください。"},
	"无法定位内置核心，请重新安装。":          {"找不到內建核心，請重新安裝。", "内蔵コアが見つかりません。再インストールしてください。"},
	"无法读取系统配置目录。":              {"無法讀取系統設定目錄。", "システム設定フォルダーを読み込めません。"},
	"无法创建应用数据目录，请检查目录权限。":      {"無法建立應用程式資料目錄，請檢查目錄權限。", "アプリデータフォルダーを作成できません。権限を確認してください。"},
	"无法读取系统缓存目录。":              {"無法讀取系統快取目錄。", "システムキャッシュフォルダーを読み込めません。"},
	"无法生成启动标识。":                {"無法產生啟動識別碼。", "起動識別子を生成できません。"},
	"无法启动核心通信。":                {"無法啟動核心通訊。", "コアとの通信を開始できません。"},
	"内置核心启动失败，请检查安装文件是否完整。":    {"內建核心啟動失敗，請確認安裝檔案是否完整。", "内蔵コアを起動できません。インストールファイルを確認してください。"},
	"核心服务提前停止，请重试或重新安装。":       {"核心服務提前停止，請重試或重新安裝。", "コアサービスが停止しました。再試行または再インストールしてください。"},
	"核心服务启动超时，请重试。":            {"核心服務啟動逾時，請重試。", "コアサービスの起動がタイムアウトしました。再試行してください。"},
	"核心版本或启动状态不匹配，请重新安装完整安装包。": {"核心版本或啟動狀態不符，請重新安裝完整安裝套件。", "コアのバージョンまたは起動状態が一致しません。完全なパッケージを再インストールしてください。"},
	"核心服务已停止，请重试。":             {"核心服務已停止，請重試。", "コアサービスが停止しました。再試行してください。"},
	"取消":                       {"取消", "キャンセル"},
	"退出":                       {"退出", "終了"},
	"退出红果短剧":                   {"退出紅果短劇", "Hongguoショートドラマを終了"},
	"确定退出红果短剧吗？观看记录会保留。":       {"確定退出紅果短劇嗎？觀看紀錄將會保留。", "Hongguoショートドラマを終了しますか？視聴履歴は保持されます。"},
	"每小时自动检查一次；播放时不打扰。下载后请自行解压替换。": {"每小時自動檢查一次；播放時不打擾。下載後請自行解壓縮並取代。", "1時間ごとに自動確認します。再生は中断しません。ダウンロード後は手動で展開して置き換えてください。"},
	"正在检查新版本…":                  {"正在檢查新版本…", "新しいバージョンを確認中…"},
	"检查更新失败，请稍后重试。":             {"檢查更新失敗，請稍後重試。", "更新を確認できません。しばらくしてから再試行してください。"},
	"当前已是最新桌面版本。":               {"目前已是最新桌面版本。", "最新のデスクトップ版です。"},
	"更新 ZIP 已下载并校验，可打开文件夹手动安装。": {"更新 ZIP 已下載並驗證，可開啟資料夾手動安裝。", "更新 ZIP のダウンロードと検証が完了しました。フォルダーを開いて手動でインストールできます。"},
	"发现新版本 ":                    {"發現新版本 ", "新しいバージョン "},
	"，可下载更新 ZIP。":               {"，可下載更新 ZIP。", " の更新 ZIP をダウンロードできます。"},
	"正在下载更新 ZIP…":               {"正在下載更新 ZIP…", "更新 ZIP をダウンロード中…"},
	"下载或校验失败，请重试。现有程序和数据不受影响。":  {"下載或驗證失敗，請重試。現有程式和資料不受影響。", "ダウンロードまたは検証に失敗しました。再試行してください。現在のアプリとデータには影響ありません。"},
	"ZIP 已下载并通过校验。请退出应用后自行解压替换，账号和记录会保留。": {"ZIP 已下載並通過驗證。請退出應用程式後自行解壓縮並取代，帳號和紀錄將會保留。", "ZIP のダウンロードと検証が完了しました。アプリを終了してから手動で展開し、置き換えてください。アカウントと履歴は保持されます。"},
	"更新 ZIP 已不在原保存位置，可重新下载。":              {"更新 ZIP 已不在原儲存位置，可重新下載。", "更新 ZIP が元の保存場所にありません。再ダウンロードできます。"},
	"无法打开文件夹，请使用下方 ZIP 完整路径手动定位。":         {"無法開啟資料夾，請使用下方 ZIP 完整路徑手動尋找。", "フォルダーを開けません。下の ZIP のフルパスから探してください。"},
	"更新 ZIP 已下载并校验，请退出应用后自行解压替换。":         {"更新 ZIP 已下載並驗證，請退出應用程式後自行解壓縮並取代。", "更新 ZIP の検証が完了しました。アプリを終了してから手動で展開し、置き換えてください。"},
	"正在探测可用更新线路…":                         {"正在偵測可用更新線路…", "利用可能な更新経路を確認中…"},
	"当前线路失败，正在尝试下一条更新线路…":                 {"目前線路失敗，正在嘗試下一條更新線路…", "現在の経路に接続できません。次の経路を試しています…"},
	"正在连接下载服务…":                           {"正在連線下載服務…", "ダウンロードサービスに接続中…"},
}

func validDesktopLocale(locale string) bool {
	return locale == "zh-CN" || locale == "zh-TW" || locale == "ja-JP"
}

func desktopText(locale, source string) string {
	index := 0
	if locale == "ja-JP" {
		index = 1
	} else if locale != "zh-TW" {
		return source
	}
	if text, ok := desktopHostMessages[source]; ok {
		return text[index]
	}
	// Preserve the actual version value, which is not translated.
	const prefix, suffix = "发现新版本 ", "，可下载更新 ZIP。"
	if strings.HasPrefix(source, prefix) && strings.HasSuffix(source, suffix) {
		version := strings.TrimSuffix(strings.TrimPrefix(source, prefix), suffix)
		return desktopHostMessages[prefix][index] + version + desktopHostMessages[suffix][index]
	}
	return source
}

func (h *coreHost) currentLocale() string {
	// Desktop diagnostic fixtures may construct a shell without a core host.
	if h == nil {
		return "zh-CN"
	}
	h.mu.RLock()
	defer h.mu.RUnlock()
	if validDesktopLocale(h.locale) {
		return h.locale
	}
	return "zh-CN"
}

// Persist only the effective locale as a tiny native mirror, so native exit
// works even before the WebView has loaded, including a failed core launch.
func (h *coreHost) loadLocale() {
	if h.dataDir == "" {
		return
	}
	value, err := os.ReadFile(filepath.Join(h.dataDir, "ui-locale"))
	if err == nil && validDesktopLocale(string(value)) {
		h.locale = string(value)
	}
}

func (h *coreHost) storeLocale(locale string) {
	h.mu.Lock()
	if h.locale == locale {
		h.mu.Unlock()
		return
	}
	h.locale = locale
	changed := h.localeChanged
	defer func() {
		h.mu.Unlock()
		if changed != nil {
			changed(h.currentLocale())
		}
	}()
	if h.dataDir == "" || os.MkdirAll(h.dataDir, 0700) != nil {
		return
	}
	file, err := os.CreateTemp(h.dataDir, ".ui-locale-")
	if err != nil {
		return
	}
	defer os.Remove(file.Name())
	_, err = file.WriteString(locale)
	closeErr := file.Close()
	if err == nil && closeErr == nil {
		_ = os.Rename(file.Name(), filepath.Join(h.dataDir, "ui-locale"))
	}
}

func (h *coreHost) onLocaleChanged(callback func(string)) {
	h.mu.Lock()
	h.localeChanged = callback
	h.mu.Unlock()
	callback(h.currentLocale())
}
