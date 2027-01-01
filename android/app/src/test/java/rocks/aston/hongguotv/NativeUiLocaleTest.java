package rocks.aston.hongguotv;

import org.junit.Test;
import static org.junit.Assert.assertEquals;

public class NativeUiLocaleTest {
    @Test public void systemLocalesAndChineseDefault() {
        assertEquals("zh-TW", NativeUiLocale.normalize("zh-Hant-HK"));
        assertEquals("zh-TW", NativeUiLocale.normalize("zh_TW"));
        assertEquals("ja-JP", NativeUiLocale.normalize("ja-JP"));
        assertEquals("zh-CN", NativeUiLocale.normalize("en-US"));
    }
    @Test public void appOwnedMessagesAndOpaqueDetails() {
        assertEquals("正在啟動紅果短劇…", NativeUiLocale.text("zh-TW", "正在启动红果短剧…"));
        assertEquals("Hongguoショートドラマを終了しますか？", NativeUiLocale.text("ja-JP", "退出红果短剧？"));
        assertEquals("發現新版本 0.2.217", NativeUiLocale.message("zh-TW", "发现新版本 0.2.217"));
        assertEquals("安裝套件已儲存：/下载/原文件.apk，請自行安裝", NativeUiLocale.message("zh-TW", "安装包已保存：/下载/原文件.apk，请自行安装"));
        assertEquals("確認に失敗：HTTP 503", NativeUiLocale.message("ja-JP", "检查失败：HTTP 503"));
        assertEquals("未知诊断原文", NativeUiLocale.message("ja-JP", "未知诊断原文"));
        assertEquals("正在启动红果短剧…", NativeUiLocale.text("zh-CN", "正在启动红果短剧…"));
    }
}
