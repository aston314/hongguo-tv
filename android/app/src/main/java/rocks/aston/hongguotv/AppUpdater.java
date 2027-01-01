package rocks.aston.hongguotv;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.PackageInstaller;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.webkit.JavascriptInterface;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Button;
import androidx.core.content.ContextCompat;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;
import org.json.JSONObject;

/** Native update transport and installation. No repository credentials enter the APK. */
final class AppUpdater {
    private static final int SAVE_APK_PERMISSION = 20401;
    interface Host {
        boolean trusted();
        boolean foreground();
        void restoreFocus();
        void allowPrompt(PromptCheck check);
    }
    interface PromptCheck { void result(boolean allowed); }
    private final Activity activity;
    private final Host host;
    private final SharedPreferences preferences;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final AtomicInteger generation = new AtomicInteger();
    private final File directory, partial, apk;
    private final UpdateTransport transport = new UpdateTransport("HongguoTV/" + BuildConfig.VERSION_NAME);
    private volatile boolean destroyed;
    private volatile String snapshot = "{}";
    private boolean started, checking, downloading, promptAllowed, manualPrompt, promptCheckPending;
    private Manifest latest;
    private String state = "idle", message = "";
    private long downloaded;
    private AlertDialog dialog;
    private ProgressBar progress;
    private TextView progressText;
    private volatile int verifiedApkCode;
    private boolean cacheCheckComplete, pendingInstallResume;
    private boolean installResultReceiverRegistered;
    private boolean savingApk;
    private volatile boolean saveCancelled;
    private Manifest pendingSavePermission, pendingSaveResume;
    private final BroadcastReceiver installResultReceiver = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) { handleInstallResult(intent); }
    };

    AppUpdater(Activity activity, Host host) {
        this.activity = activity; this.host = host;
        preferences = activity.getSharedPreferences("HongguoTVUpdates", Activity.MODE_PRIVATE);
        directory = new File(activity.getCacheDir(), "app-updates");
        partial = new File(directory, "update.part"); apk = new File(directory, "update.apk");
        try { latest = new Manifest(new JSONObject(preferences.getString("manifest", "{}")), activity.getPackageName()); }
        catch (Exception invalid) { latest = null; }
        if (latest != null && latest.code > BuildConfig.VERSION_CODE && latest.minSdk <= Build.VERSION.SDK_INT) state = "available";
        IntentFilter installResultFilter = new IntentFilter(UpdateInstallReceiver.ACTION_RESULT);
        ContextCompat.registerReceiver(activity, installResultReceiver, installResultFilter, ContextCompat.RECEIVER_NOT_EXPORTED);
        installResultReceiverRegistered = true;
        publish();
    }

    private static final class Manifest {
        final int code, minSdk;
        final long bytes;
        final String name, packageName, sha256, url, notes;
        final JSONObject json;
        Manifest(JSONObject json, String installedPackage) throws Exception {
            if (json.getInt("schema") != 1) throw new IOException("不支持的版本信息格式");
            this.json = json;
            code = json.getInt("version_code"); minSdk = json.getInt("min_sdk");
            name = json.getString("version_name"); packageName = json.getString("package_name");
            bytes = json.getLong("size"); sha256 = json.getString("sha256").toLowerCase(java.util.Locale.ROOT);
            url = json.getString("download_url"); notes = json.optString("release_notes", "");
            UpdatePolicy.validateVariant(BuildConfig.VARIANT_ID, json.optString("variant", ""), packageName, minSdk);
            UpdatePolicy.validate(packageName, code, name, minSdk, bytes, sha256, url, installedPackage, BuildConfig.VERSION_CODE, BuildConfig.VERSION_NAME);
            if (notes.length() > 16000) throw new IOException("版本说明过长");
        }
    }

    final class Bridge {
        @JavascriptInterface public String getStatus() { if (!host.trusted()) return "{}";
            try {
                JSONObject value = new JSONObject(snapshot);
                String locale = NativeUiLocale.effective(activity);
                value.put("message", NativeUiLocale.message(locale, value.optString("message")));
                value.put("edition", NativeUiLocale.text(locale, value.optString("edition")));
                return value.toString();
            } catch (Exception ignored) { return snapshot; } }
        @JavascriptInterface public void check() { if (host.trusted()) activity.runOnUiThread(() -> checkNow(true)); }
        @JavascriptInterface public void automatic() { if (host.trusted()) activity.runOnUiThread(() -> { if (started && host.foreground() && host.trusted()) checkNow(false); }); }
        @JavascriptInterface public void install() {
            if (host.trusted()) activity.runOnUiThread(() -> {
                if (latest != null && "ready".equals(state)) launchInstaller(latest);
            });
        }
        @JavascriptInterface public void setPromptAllowed(boolean allowed) {
            if (host.trusted()) activity.runOnUiThread(() -> { promptAllowed = allowed; maybePrompt(); });
        }
    }

    void start() {
        if (started || destroyed) return;
        started = true;
        worker.execute(this::cleanupCache);
        if (BuildConfig.DEBUG) { state = "unsupported"; message = "调试版不覆盖更新，请使用正式版"; publish(); return; }
        checkNow(false);
    }

    private void cleanupCache() {
        directory.mkdirs();
        partial.delete();
        try {
            if (apk.isFile()) {
                PackageInfo info = activity.getPackageManager().getPackageArchiveInfo(apk.getPath(), 0);
                if (info == null || info.versionCode <= BuildConfig.VERSION_CODE
                        || System.currentTimeMillis() - apk.lastModified() > UpdatePolicy.APK_RETENTION) apk.delete();
                Manifest target = latest;
                if (apk.isFile() && target != null && apk.length() == target.bytes && info != null && info.versionCode == target.code) {
                    try {
                        if (!hash(apk).equals(target.sha256)) throw new IOException("安装包完整性校验失败");
                        verifyArchive(target, apk);
                        verifiedApkCode = target.code;
                        activity.runOnUiThread(() -> {
                            if (destroyed || latest != target || verifiedApkCode != target.code) return;
                            state = "ready"; downloaded = target.bytes; message = "更新包已验证，可继续安装"; publish();
                        });
                    } catch (Exception invalid) { apk.delete(); }
                }
            }
        } finally {
            activity.runOnUiThread(() -> {
                cacheCheckComplete = true;
                if (pendingInstallResume && !destroyed && host.foreground()) {
                    pendingInstallResume = false;
                    resume();
                }
            });
        }
    }

    private void checkNow(boolean manual) {
        if (destroyed || downloading || checking || savingApk || pendingSavePermission != null || pendingSaveResume != null || "installing".equals(state) || BuildConfig.DEBUG
                || preferences.getBoolean("waiting_permission", false)
                || preferences.getBoolean("waiting_installer", false)) return;
        long now = System.currentTimeMillis();
        if (!manual && (!host.foreground() || dialog != null || promptCheckPending || !UpdatePolicy.automaticCheckDue(now, preferences.getLong("last_auto_attempt", 0)))) return;
        preferences.edit().putLong("last_auto_attempt", now).apply();
        checking = true; manualPrompt = manual; state = "checking"; message = "正在检查更新…"; publish();
        final int epoch = generation.incrementAndGet();
        final int minExpectedCode = latest == null ? BuildConfig.VERSION_CODE : Math.max(BuildConfig.VERSION_CODE, latest.code);
        worker.execute(() -> {
            Manifest result = null;
            String error = "暂时无法连接更新服务，请稍后重试";
            String origin = UpdatePolicy.manifestUrl(BuildConfig.VARIANT_ID) + "?check=" + System.currentTimeMillis();
            String recent = recentRoute("manifest");
            UpdateTransport.Guard guard = () -> ensureValid(epoch);
            UpdateTransport.Work<Manifest> read = attempt -> {
                Manifest candidate = new Manifest(new JSONObject(readManifest(attempt)), activity.getPackageName());
                if (candidate.code < minExpectedCode) throw new IOException("更新信息尚未刷新，请稍后重试");
                return candidate;
            };
            for (List<String> batch : UpdateRoutes.batches(origin, recent)) {
                if (!valid(epoch)) return;
                try {
                    // Single remembered route first, otherwise race only bounded metadata bodies.
                    List<UpdateTransport.Result<Manifest>> values;
                    if (batch.size() == 1 && (origin.equals(batch.get(0)) ||
                            (recent + origin).equals(batch.get(0)))) {
                        values = java.util.Collections.singletonList(
                                transport.request(batch.get(0), guard, UpdateRoutes.MANIFEST_MS, read));
                    } else {
                        values = transport.batch(batch, guard, UpdateRoutes.MANIFEST_MS, true, read);
                    }
                    if (!values.isEmpty()) {
                        UpdateTransport.Result<Manifest> candidate = values.get(0);
                        if (!valid(epoch)) return;
                        rememberRoute("manifest", origin, candidate.source);
                        result = candidate.value;
                        break;
                    }
                } catch (Exception failure) { error = friendly(failure); }
            }
            final Manifest response = result;
            final String failure = error;
            activity.runOnUiThread(() -> {
                if (!valid(epoch)) return;
                checking = false;
                if (response == null) { state = "error"; message = "检查失败：" + failure; publish(); return; }
                latest = response;
                preferences.edit().putString("manifest", response.json.toString()).apply();
                if (response.minSdk > Build.VERSION.SDK_INT) { state = "incompatible"; message = "新版本需要更高版本的 Android"; }
                else if (response.code > BuildConfig.VERSION_CODE && verifiedApkCode == response.code) { state = "ready"; message = "更新包已验证，可继续安装"; }
                else if (response.code > BuildConfig.VERSION_CODE) { state = "available"; message = "发现新版本 " + response.name; }
                else { state = "current"; message = "已是最新版本"; }
                publish(); maybePrompt();
            });
        });
    }

    private String recentRoute(String kind) {
        return UpdateRoutes.recent(preferences.getString("update_route_" + kind, ""),
                preferences.getLong("update_route_time_" + kind, 0), System.currentTimeMillis());
    }

    // Remember only a fully verified result. Direct success never moves direct ahead of proxies.
    private void rememberRoute(String kind, String origin, String source) {
        preferences.edit().putString("update_route_" + kind, UpdateRoutes.prefix(origin, source))
                .putLong("update_route_time_" + kind, System.currentTimeMillis()).apply();
    }

    private String readManifest(UpdateTransport.Attempt attempt) throws Exception {
        HttpURLConnection request = attempt.open();
        try (InputStream stream = attempt.stream(request); ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[4096]; int count;
            while ((count = stream.read(buffer)) != -1) {
                attempt.check();
                if (output.size() + count > 65536) throw new IOException("版本信息超过大小限制");
                output.write(buffer, 0, count);
            }
            attempt.check();
            return output.toString("UTF-8");
        }
    }

    private void checkPackageLength(HttpURLConnection request, long expected) throws IOException {
        String lengthHeader = request.getHeaderField("Content-Length");
        if (lengthHeader != null && Long.parseLong(lengthHeader) != expected)
            throw new IOException("安装包大小不匹配");
    }

    // Use the same plain GET as the full request, not HEAD or a Range that mirrors may handle differently.
    // Read at most 32 KiB and disconnect; a successful probe only ranks the route, not the APK.
    private Boolean probePackage(UpdateTransport.Attempt attempt, Manifest target) throws Exception {
        HttpURLConnection request = attempt.open();
        checkPackageLength(request, target.bytes);
        int expected = (int) Math.min(target.bytes, UpdateRoutes.PROBE_BYTES);
        if (expected < 4) throw new IOException("安装包大小不匹配");
        byte[] prefix = new byte[expected];
        try (InputStream stream = attempt.stream(request)) {
            int total = 0;
            while (total < expected) {
                int n = stream.read(prefix, total, expected - total);
                if (n < 0) throw new IOException("更新线路未返回完整探测数据");
                if (n > 0) total += n;
            }
            // Explicitly terminate the response before closing a partially read stream.
            attempt.endProbeResponse();
        }
        if (prefix[0] != 'P' || prefix[1] != 'K' || prefix[2] != 3 || prefix[3] != 4)
            throw new IOException("更新线路没有返回安装包数据");
        attempt.check();
        return true;
    }

    private boolean canShow() {
        return !destroyed && host.foreground() && host.trusted() && promptAllowed
                && !activity.isFinishing() && !activity.isDestroyed() && dialog == null;
    }

    private void maybePrompt() {
        if (!"available".equals(state) || latest == null || !canShow() || promptCheckPending) return;
        if (!manualPrompt && preferences.getInt("dismissed_code", 0) >= latest.code) return;
        final Manifest target = latest;
        promptCheckPending = true;
        host.allowPrompt(allowed -> {
            promptCheckPending = false;
            if (!allowed || !canShow() || target != latest || !"available".equals(state)) return;
            manualPrompt = false;
            AlertDialog prompt = new AlertDialog.Builder(activity).setTitle(tr("发现新版本 ") + target.name)
                .setMessage((target.notes.isEmpty() ? tr("红果短剧有新版本可以安装。") : target.notes) + "\n\n" + tr("覆盖升级保留账号和记录。"))
                .setNegativeButton(tr("稍后"), (d, which) -> defer(target))
                .setPositiveButton(tr("立即更新"), (d, which) -> beginDownload(target)).create();
            prompt.setOnCancelListener(d -> defer(target));
            show(prompt, AlertDialog.BUTTON_NEGATIVE);
        });
    }

    private void defer(Manifest target) {
        preferences.edit().putInt("dismissed_code", target.code).apply();
    }

    private void show(AlertDialog next, int focusButton) {
        dialog = next;
        next.setOnShowListener(d -> next.getButton(focusButton).requestFocus());
        next.setOnDismissListener(d -> {
            if (dialog == next) dialog = null;
            if (!destroyed) host.restoreFocus();
        });
        next.show();
    }

    private void beginDownload(Manifest target) {
        // The confirmation is dismissed by Android after its click listener returns.
        activity.getWindow().getDecorView().post(() -> {
            if (destroyed || downloading || savingApk || pendingSavePermission != null || pendingSaveResume != null) return;
            if (dialog != null) { AlertDialog old = dialog; dialog = null; old.dismiss(); }
            downloading = true; downloaded = 0; state = "downloading"; message = "正在下载 " + target.name; publish();
            final int epoch = generation.incrementAndGet();
            showDownloadProgress();
            worker.execute(() -> download(target, epoch));
        });
    }

    private void showDownloadProgress() {
        LinearLayout panel = new LinearLayout(activity); panel.setOrientation(LinearLayout.VERTICAL);
        int padding = Math.round(24 * activity.getResources().getDisplayMetrics().density);
        panel.setPadding(padding, padding, padding, padding);
        progressText = new TextView(activity); progressText.setText(tr("正在连接下载服务…")); progressText.setTextSize(17);
        progress = new ProgressBar(activity, null, android.R.attr.progressBarStyleHorizontal);
        progress.setMax(100); progress.setIndeterminate(true);
        panel.addView(progressText); panel.addView(progress, new LinearLayout.LayoutParams(-1, -2));
        AlertDialog next = new AlertDialog.Builder(activity).setTitle(tr("下载更新")).setView(panel)
                .setNegativeButton(tr("取消"), (d, which) -> cancelDownload()).create();
        next.setOnCancelListener(d -> cancelDownload());
        show(next, AlertDialog.BUTTON_NEGATIVE);
    }

    private void download(Manifest target, int epoch) {
        String error = "下载暂时不可用";
        try {
            directory.mkdirs();
            if (apk.isFile() && apk.length() == target.bytes && hash(apk).equals(target.sha256)) {
                verifyArchive(target, apk); completed(target, epoch); return;
            }
            apk.delete();
            String recent = recentRoute("apk");
            UpdateTransport.Guard guard = () -> ensureValid(epoch);
            boolean first = true;
            for (List<String> batch : UpdateRoutes.batches(target.url, recent)) {
                ensureValid(epoch);
                List<String> sources = new ArrayList<>();
                if (batch.size() == 1 && (target.url.equals(batch.get(0)) ||
                        (recent + target.url).equals(batch.get(0)))) {
                    sources.add(batch.get(0));
                } else {
                    progressStatus(epoch, "正在检测可用更新线路…");
                    try {
                        List<UpdateTransport.Result<Boolean>> probed =
                                transport.batch(batch, guard, UpdateRoutes.FIRST_BYTE_MS, false,
                                        attempt -> probePackage(attempt, target));
                        for (UpdateTransport.Result<Boolean> item : probed) sources.add(item.source);
                    } catch (Exception failure) {
                        ensureValid(epoch);
                        error = friendly(failure);
                    }
                }
                for (String source : sources) {
                    ensureValid(epoch);
                    partial.delete();
                    progressStatus(epoch, target.url.equals(source)
                            ? "代理线路已尝试完毕，正在直连 GitHub…"
                            : first ? "正在连接更新服务…" : "当前线路失败，正在尝试下一条更新线路…");
                    first = false;
                    try {
                        // At most one full APK transfer at a time. Re-open the route from byte zero.
                        transport.request(source, guard, 0, attempt -> {
                            HttpURLConnection request = attempt.open();
                            checkPackageLength(request, target.bytes);
                            try (InputStream stream = attempt.stream(request)) {
                                UpdateFiles.copyChecked(stream, partial, target.bytes, target.sha256, new UpdateFiles.Monitor() {
                                    private long lastProgress;
                                    private final UpdateRoutes.SpeedWindow speed = new UpdateRoutes.SpeedWindow();
                                    public void check() throws IOException { attempt.check(); }
                                    public void progress(long bytes) throws IOException {
                                        long now = android.os.SystemClock.elapsedRealtime();
                                        speed.received(bytes, now);
                                        if (now - lastProgress > 250) { updateProgress(bytes, target.bytes, epoch); lastProgress = now; }
                                    }
                                });
                            }
                            ensureValid(epoch);
                            verifyArchive(target, partial);
                            return true;
                        });
                        ensureValid(epoch);
                        if (!partial.renameTo(apk)) throw new IOException("无法保存更新安装包");
                        rememberRoute("apk", target.url, source);
                        verifiedApkCode = target.code;
                        completed(target, epoch); return;
                    } catch (Exception failure) {
                        partial.delete(); error = friendly(failure);
                    }
                }
            }
            throw new IOException(error);
        } catch (Exception failure) {
            partial.delete();
            apk.delete();
            final String text = friendly(failure);
            activity.runOnUiThread(() -> {
                if (!valid(epoch)) return;
                downloading = false; dismissDialog(); state = "error"; message = "下载失败：" + text; publish();
                showFailure(message);
            });
        }
    }

    private void progressStatus(int epoch, String text) {
        activity.runOnUiThread(() -> {
            if (!valid(epoch)) return;
            downloaded = 0; message = text; publish();
            if (progress != null) progress.setIndeterminate(true);
            if (progressText != null) progressText.setText(tr(message));
        });
    }

    private void completed(Manifest target, int epoch) {
        activity.runOnUiThread(() -> {
            if (!valid(epoch)) return;
            downloading = false; downloaded = target.bytes; verifiedApkCode = target.code; state = "ready"; message = "安装包已验证，可以安装";
            latest = target; dismissDialog(); publish();
            if (host.foreground()) launchInstaller(target);
        });
    }

    private void updateProgress(long bytes, long total, int epoch) {
        activity.runOnUiThread(() -> {
            if (!valid(epoch) || !downloading) return;
            downloaded = bytes; publish();
            if (progress != null) { progress.setIndeterminate(false); progress.setProgress((int) (bytes * 100 / total)); }
            if (progressText != null) progressText.setText(String.format(java.util.Locale.ROOT,
                    tr("已下载 %.1f / %.1f MB · %d%%"), bytes / 1048576.0, total / 1048576.0, bytes * 100 / total));
        });
    }

    private void verifyArchive(Manifest target, File file) throws Exception {
        PackageManager manager = activity.getPackageManager();
        PackageInfo archive = manager.getPackageArchiveInfo(file.getPath(), PackageManager.GET_SIGNATURES);
        PackageInfo installed = manager.getPackageInfo(activity.getPackageName(), PackageManager.GET_SIGNATURES);
        if (archive == null || !UpdatePolicy.matchingArchive(installed.packageName, installed.versionCode,
                archive.packageName, archive.versionCode, archive.versionName, target.code, target.name,
                signerHashes(installed.signatures), signerHashes(archive.signatures)))
            throw new IOException("安装包的应用、版本或签名不匹配，已停止安装");
        if (Build.VERSION.SDK_INT >= 24 && archive.applicationInfo.minSdkVersion > Build.VERSION.SDK_INT)
            throw new IOException("设备 Android 版本不满足安装要求");
    }

    private String[] signerHashes(Signature[] signatures) throws Exception {
        if (signatures == null) return new String[0];
        String[] result = new String[signatures.length];
        for (int i = 0; i < signatures.length; i++) result[i] = UpdatePolicy.hex(MessageDigest.getInstance("SHA-256").digest(signatures[i].toByteArray()));
        return result;
    }

    private String hash(File file) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        try (InputStream input = new FileInputStream(file)) {
            byte[] buffer = new byte[32768]; int count;
            while ((count = input.read(buffer)) != -1) digest.update(buffer, 0, count);
        }
        return UpdatePolicy.hex(digest.digest());
    }

    private void launchInstaller(Manifest target) {
        if (!apk.isFile() || apk.length() != target.bytes || verifiedApkCode != target.code || destroyed
                || savingApk || pendingSavePermission != null || pendingSaveResume != null) return;
        boolean canRequestInstalls = Build.VERSION.SDK_INT < 26 || activity.getPackageManager().canRequestPackageInstalls();
        String failure = "";
        for (String route : UpdateInstallPolicy.routes(
                UpdateInstallPolicy.canUsePackageInstallerSession(Build.VERSION.SDK_INT, canRequestInstalls))) {
            if (UpdateInstallPolicy.VIEW.equals(route)) {
                try {
                    launchViewInstaller(target);
                    return;
                } catch (Exception viewFailure) {
                    failure = "普通安装入口失败：" + friendly(viewFailure);
                    clearInstallerAttempt();
                }
            } else if (UpdateInstallPolicy.INSTALL_PACKAGE.equals(route)) {
                try {
                    launchPackageInstaller(target);
                    return;
                } catch (Exception packageFailure) {
                    failure += "\n备用安装入口失败：" + friendly(packageFailure);
                    clearInstallerAttempt();
                }
            } else if (UpdateInstallPolicy.SESSION.equals(route)) {
                launchSessionInstaller(target, failure);
                return;
            } else if (UpdateInstallPolicy.SETTINGS.equals(route)) {
                showInstallPermission(target, "系统安装器无法启动。" + failure + "\n请允许红果短剧安装更新后重试。");
                return;
            }
        }
    }

    private void launchSessionInstaller(Manifest target, String reason) {
        if (!apk.isFile() || apk.length() != target.bytes || verifiedApkCode != target.code || destroyed) return;
        if (Build.VERSION.SDK_INT >= 26 && !activity.getPackageManager().canRequestPackageInstalls()) {
            showInstallPermission(target, "请先允许红果短剧安装更新，再使用备用安装流程。");
            return;
        }
        rememberInstallHandoff(target, "session");
        state = "installing"; message = "正在准备备用系统安装入口…"; publish();
        worker.execute(() -> {
            try {
                installWithPackageInstaller(target);
            } catch (Exception sessionFailure) {
                preferences.edit().putBoolean("waiting_installer", false)
                        .putInt("install_status", PackageInstaller.STATUS_FAILURE)
                        .putString("install_message", "系统安装器启动失败：" + friendly(sessionFailure)).apply();
                activity.runOnUiThread(() -> {
                    if (!destroyed && latest == target) showInstallRecovery(target,
                            reason + "\n备用安装入口失败：" + friendly(sessionFailure));
                });
            }
        });
    }

    void resume() {
        if (destroyed) return;
        if (pendingSaveResume != null) {
            completeSavePermission();
            return;
        }
        int targetCode = preferences.getInt("install_target_code", 0);
        if (targetCode <= 0) { publish(); if (started) checkNow(false); return; }
        if (BuildConfig.VERSION_CODE >= targetCode) {
            clearInstallHandoff();
            state = "current"; message = "更新已安装"; publish(); return;
        }
        Manifest target = latest != null && latest.code == targetCode ? latest : null;
        if (target == null || !apk.isFile() || apk.length() != target.bytes) {
            preferences.edit().putBoolean("waiting_permission", false).putBoolean("waiting_installer", false).apply();
            message = "已下载的更新包不可用，请重新检查更新"; publish(); return;
        }
        if (!cacheCheckComplete || verifiedApkCode != target.code) {
            pendingInstallResume = true;
            return;
        }
        if (preferences.getBoolean("waiting_permission", false)) {
            preferences.edit().putBoolean("waiting_permission", false).apply();
            if (Build.VERSION.SDK_INT < 26 || activity.getPackageManager().canRequestPackageInstalls()) {
                launchInstaller(target);
            } else {
                showInstallRecovery(target, "安装权限尚未开启。已验证的安装包仍保留，可继续授权或重试。");
            }
            return;
        }
        if (preferences.getBoolean("waiting_installer", false)) {
            int status = preferences.getInt("install_status", Integer.MIN_VALUE);
            String detail = preferences.getString("install_message", "");
            preferences.edit().putBoolean("waiting_installer", false).remove("install_status").remove("install_message").apply();
            String reason = status == Integer.MIN_VALUE || status == PackageInstaller.STATUS_PENDING_USER_ACTION
                    ? "系统安装尚未完成。安装包已保留，可再次打开安装界面。"
                    : UpdateInstallStatus.message(status, detail, Build.VERSION.SDK_INT);
            showInstallRecovery(target, reason);
            return;
        }
        consumeInstallerResult();
        publish();
    }

    private void handleInstallResult(Intent intent) {
        if (intent == null) return;
        int targetCode = intent.getIntExtra(UpdateInstallReceiver.EXTRA_TARGET_CODE, 0);
        int status = intent.getIntExtra(UpdateInstallReceiver.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
        String detail = intent.getStringExtra(UpdateInstallReceiver.EXTRA_STATUS_MESSAGE);
        if (targetCode <= 0 || status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
                state = "installing"; message = "等待系统确认安装…"; publish();
            }
            return;
        }
        handleTerminalInstallResult(targetCode, status, detail);
    }

    private void consumeInstallerResult() {
        int status = preferences.getInt("install_status", Integer.MIN_VALUE);
        if (status == Integer.MIN_VALUE) return;
        int targetCode = preferences.getInt("install_target_code", 0);
        String detail = preferences.getString("install_message", "");
        preferences.edit().remove("install_status").remove("install_message").putBoolean("waiting_installer", false).apply();
        handleTerminalInstallResult(targetCode, status, detail);
    }

    private void handleTerminalInstallResult(int targetCode, int status, String detail) {
        if (status == PackageInstaller.STATUS_SUCCESS) {
            clearInstallHandoff(); state = "current"; message = "更新已安装"; publish(); return;
        }
        if (latest == null || latest.code != targetCode) return;
        state = "ready";
        message = "安装未完成，已保留验证过的安装包";
        publish();
        if (host.foreground() && !destroyed) showInstallRecovery(latest,
                UpdateInstallStatus.message(status, detail, Build.VERSION.SDK_INT));
    }

    private void showInstallPermission(Manifest target, String explanation) {
        AlertDialog permission = new AlertDialog.Builder(activity).setTitle(tr("允许安装更新"))
                .setMessage(tr(explanation))
                .setNegativeButton(tr("稍后"), null)
                .setPositiveButton(tr("去设置"), (d, which) -> openInstallPermissionSettings(target))
                .create();
        show(permission, AlertDialog.BUTTON_NEGATIVE);
    }

    private void openInstallPermissionSettings(Manifest target) {
        preferences.edit().putInt("install_target_code", target.code)
                .putString("manifest", target.json.toString()).putBoolean("waiting_permission", true)
                .putBoolean("waiting_installer", false).apply();
        try {
            activity.startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + activity.getPackageName())));
        } catch (Exception specificFailure) {
            try {
                activity.startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                        Uri.parse("package:" + activity.getPackageName())));
            } catch (Exception fallbackFailure) {
                preferences.edit().putBoolean("waiting_permission", false).apply();
                showInstallRecovery(target, "设备无法打开安装权限设置。请在系统设置中允许此应用安装未知来源应用后，回到这里继续安装。");
            }
        }
    }

    private void showInstallRecovery(Manifest target, String explanation) {
        preferences.edit().putBoolean("waiting_installer", false).remove("install_status").remove("install_message").apply();
        state = "ready"; message = "安装未完成，已保留验证过的安装包"; publish();
        if (!host.foreground() || destroyed || dialog != null) return;
        String attemptedRoute = preferences.getString("install_mode", "");
        boolean retryAlternative = UpdateInstallPolicy.INSTALL_PACKAGE.equals(
                UpdateInstallPolicy.retryRoute(attemptedRoute));
        AlertDialog.Builder retry = new AlertDialog.Builder(activity).setTitle(tr("继续安装 ") + target.name)
                .setMessage(tr(explanation) + "\n\n" + tr("已校验的安装包仍保留，可以重试安装。"))
                .setNegativeButton(tr("稍后"), null)
                .setPositiveButton(retryAlternative ? tr("尝试备用安装器") : tr("继续安装"), (d, which) -> {
                    if (retryAlternative) launchAlternativeInstaller(target, explanation);
                    else launchInstaller(target);
                });
        LinearLayout exportPanel = new LinearLayout(activity);
        exportPanel.setOrientation(LinearLayout.VERTICAL);
        int padding = Math.round(24 * activity.getResources().getDisplayMetrics().density);
        exportPanel.setPadding(padding, 0, padding, 0);
        Button save = new Button(activity);
        save.setText(tr("保存安装包"));
        save.setOnClickListener(view -> {
            dismissDialog();
            activity.getWindow().getDecorView().post(() -> saveApk(target));
        });
        exportPanel.addView(save, new LinearLayout.LayoutParams(-1, -2));
        TextView hint = new TextView(activity);
        hint.setText(tr("保存到下载目录后，请通过电视文件管理器自行安装。"));
        hint.setTextSize(15);
        exportPanel.addView(hint);
        retry.setView(exportPanel);
        if (Build.VERSION.SDK_INT >= 26 && !activity.getPackageManager().canRequestPackageInstalls()) {
            retry.setNeutralButton(tr("去设置"), (d, which) -> openInstallPermissionSettings(target));
        } else {
            retry.setNeutralButton(tr("备用方式"), (d, which) -> launchSessionInstaller(target, explanation));
        }
        show(retry.create(), AlertDialog.BUTTON_POSITIVE);
    }

    private void saveApk(Manifest target) {
        if (destroyed || savingApk || pendingSavePermission != null || !host.foreground() || !host.trusted()) return;
        if (latest != target || verifiedApkCode != target.code || !apk.isFile() || apk.length() != target.bytes) {
            showFailure("已下载的安装包不可用，请重新检查更新。");
            return;
        }
        if (!hasSavePermission()) {
            pendingSavePermission = target;
            try {
                activity.requestPermissions(new String[]{android.Manifest.permission.READ_EXTERNAL_STORAGE,
                        android.Manifest.permission.WRITE_EXTERNAL_STORAGE}, SAVE_APK_PERMISSION);
            } catch (RuntimeException failure) {
                pendingSavePermission = null;
                showSaveResult("安装包未保存", "无法申请存储权限，请允许存储权限后重试。原安装包仍保留。");
            }
            return;
        }
        savingApk = true; saveCancelled = false;
        message = "正在保存安装包…"; publish();
        AlertDialog saving = new AlertDialog.Builder(activity).setTitle(tr("保存安装包"))
                .setMessage(tr("正在保存到下载目录…"))
                .setNegativeButton(tr("取消"), (d, which) -> saveCancelled = true).create();
        saving.setOnCancelListener(d -> saveCancelled = true);
        show(saving, AlertDialog.BUTTON_NEGATIVE);
        worker.execute(() -> {
            UpdateApkSaver.SavedApk saved = null;
            String failure = null;
            try {
                verifyArchive(target, apk);
                saved = UpdateApkSaver.save(activity, apk, Uri.parse(target.url).getLastPathSegment(),
                        target.bytes, target.sha256, new UpdateFiles.Monitor() {
                            public void check() throws IOException {
                                if (destroyed || saveCancelled || Thread.currentThread().isInterrupted()) throw new IOException("已取消保存");
                            }
                            public void progress(long bytes) { }
                        });
            } catch (Exception error) {
                failure = error instanceof SecurityException ? "无法写入下载目录，请检查存储权限" : friendly(error);
            }
            final UpdateApkSaver.SavedApk result = saved;
            final String detail = failure;
            activity.runOnUiThread(() -> {
                savingApk = false;
                if (destroyed) return;
                if (dialog == saving) dismissDialog();
                if (result != null) {
                    message = "安装包已保存：" + result.location + "，请自行安装"; publish();
                    showSaveResult("安装包已保存", tr("文件：") + result.name + "\n" + tr("位置：") + result.location
                            + "\n\n" + tr("请在电视文件管理器中打开该 APK，自行完成安装。"));
                } else if (saveCancelled) {
                    message = "已取消保存，原安装包仍保留"; publish();
                } else {
                    message = "安装包保存失败，原安装包仍保留"; publish();
                    showSaveResult("安装包未保存", detail + "\n\n原安装包仍保留，可以重试保存或继续安装。");
                }
            });
        });
    }

    boolean onRequestPermissionsResult(int requestCode) {
        if (requestCode != SAVE_APK_PERMISSION) return false;
        Manifest target = pendingSavePermission;
        pendingSavePermission = null;
        if (destroyed || target == null) return true;
        // Permission results may precede Activity.onResume on older Android.
        pendingSaveResume = target;
        if (host.foreground()) completeSavePermission();
        return true;
    }

    private void completeSavePermission() {
        Manifest target = pendingSaveResume;
        pendingSaveResume = null;
        if (target == null || destroyed) return;
        if (hasSavePermission()) {
            saveApk(target);
        } else {
            message = "未获得存储权限，安装包未保存"; publish();
            showSaveResult("安装包未保存", "未获得存储权限，无法保存到下载目录。原安装包仍保留，您可以稍后重试。");
        }
    }

    private boolean hasSavePermission() {
        // Android 6 requires read access even for a write-only public storage operation.
        return Build.VERSION.SDK_INT < 23 || Build.VERSION.SDK_INT >= 29
                || ContextCompat.checkSelfPermission(activity, android.Manifest.permission.READ_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED
                && ContextCompat.checkSelfPermission(activity, android.Manifest.permission.WRITE_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED;
    }

    private void showSaveResult(String title, String text) {
        if (destroyed || !host.foreground() || dialog != null) return;
        show(new AlertDialog.Builder(activity).setTitle(tr(title)).setMessage(tr(text))
                .setPositiveButton(tr("知道了"), null).create(), AlertDialog.BUTTON_POSITIVE);
    }

    private void rememberInstallHandoff(Manifest target, String mode) {
        preferences.edit().putInt("install_target_code", target.code)
                .putString("install_mode", mode).putInt("install_status", Integer.MIN_VALUE)
                .putString("install_message", "").putString("manifest", target.json.toString())
                .putBoolean("waiting_permission", false).putBoolean("waiting_installer", true).apply();
    }

    private void clearInstallerAttempt() {
        preferences.edit().remove("install_target_code").putBoolean("waiting_installer", false)
                .remove("install_status").remove("install_message").remove("install_mode").apply();
    }

    private void clearInstallHandoff() {
        preferences.edit().remove("install_target_code").remove("install_mode")
                .remove("install_status").remove("install_message")
                .putBoolean("waiting_permission", false).putBoolean("waiting_installer", false).apply();
    }

    private void launchViewInstaller(Manifest target) throws Exception {
        launchInstallerIntent(target, UpdateInstallPolicy.VIEW, Intent.ACTION_VIEW);
    }

    private void launchPackageInstaller(Manifest target) throws Exception {
        launchInstallerIntent(target, UpdateInstallPolicy.INSTALL_PACKAGE, Intent.ACTION_INSTALL_PACKAGE);
    }

    private void launchInstallerIntent(Manifest target, String mode, String action) throws Exception {
        rememberInstallHandoff(target, mode);
        Intent install = new Intent(action);
        Uri uri = Uri.parse("content://" + activity.getPackageName() + ".updates/apk");
        install.setDataAndType(uri, "application/vnd.android.package-archive");
        install.setClipData(ClipData.newUri(activity.getContentResolver(), "update", uri));
        install.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        activity.startActivity(install);
        state = "installing"; message = "已打开系统安装器，请完成系统确认"; publish();
    }

    private void launchAlternativeInstaller(Manifest target, String reason) {
        if (!apk.isFile() || apk.length() != target.bytes || verifiedApkCode != target.code || destroyed) return;
        try {
            launchPackageInstaller(target);
        } catch (Exception packageFailure) {
            String combined = reason + "\n备用安装入口失败：" + friendly(packageFailure);
            clearInstallerAttempt();
            if (UpdateInstallPolicy.canUsePackageInstallerSession(Build.VERSION.SDK_INT,
                    Build.VERSION.SDK_INT < 26 || activity.getPackageManager().canRequestPackageInstalls())) {
                launchSessionInstaller(target, combined);
            } else {
                showInstallPermission(target, "系统安装器无法启动。" + combined + "\n请允许红果短剧安装更新后重试。");
            }
        }
    }

    private void installWithPackageInstaller(Manifest target) throws Exception {
        PackageInstaller installer = activity.getPackageManager().getPackageInstaller();
        PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        params.setAppPackageName(activity.getPackageName());
        params.setSize(apk.length());
        if (Build.VERSION.SDK_INT >= 31) params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_REQUIRED);
        int sessionId = installer.createSession(params);
        boolean committed = false;
        PackageInstaller.Session session = null;
        try {
            session = installer.openSession(sessionId);
            try (InputStream input = new FileInputStream(apk);
                 OutputStream output = session.openWrite("base.apk", 0, apk.length())) {
                byte[] buffer = new byte[32768]; int count;
                while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
                session.fsync(output);
            }
            rememberInstallHandoff(target, "session");
            Intent callback = new Intent(activity, UpdateInstallReceiver.class);
            callback.setAction(UpdateInstallReceiver.ACTION_STATUS);
            callback.setData(Uri.parse("hongguo-update://session/" + sessionId));
            callback.putExtra(UpdateInstallReceiver.EXTRA_TARGET_CODE, target.code);
            int flags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= 31) flags |= PendingIntent.FLAG_MUTABLE;
            PendingIntent status = PendingIntent.getBroadcast(activity, sessionId, callback, flags);
            session.commit(status.getIntentSender());
            committed = true;
        } finally {
            if (session != null) {
                try { session.close(); } catch (Exception ignored) { }
            }
            if (!committed) {
                try { installer.abandonSession(sessionId); } catch (Exception ignored) { }
            }
        }
    }

    private void showFailure(String text) {
        if (!host.foreground() || destroyed || dialog != null) return;
        show(new AlertDialog.Builder(activity).setTitle(tr("更新未完成")).setMessage(tr(text))
                .setPositiveButton(tr("知道了"), null).create(), AlertDialog.BUTTON_POSITIVE);
    }

    private void cancelDownload() {
        generation.incrementAndGet();
        transport.cancel();
        downloading = false; state = latest == null ? "idle" : "available"; message = "已取消下载";
        if (latest != null) defer(latest);
        publish();
    }

    boolean back() {
        if (dialog == null || !dialog.isShowing()) return false;
        dialog.cancel(); return true;
    }

    private void dismissDialog() {
        if (dialog != null) { AlertDialog old = dialog; dialog = null; old.dismiss(); }
        progress = null; progressText = null;
    }

    private boolean valid(int epoch) { return !destroyed && generation.get() == epoch; }
    private void ensureValid(int epoch) throws IOException { if (!valid(epoch)) throw new IOException("更新操作已取消"); }
    private String friendly(Exception error) {
        if (error instanceof java.net.SocketTimeoutException) return "连接超时，应用会自动尝试其他更新线路";
        if (error instanceof java.net.UnknownHostException) return "无法连接更新服务，应用会自动尝试其他线路";
        return error.getMessage() == null ? "网络或文件校验失败" : error.getMessage();
    }

    private String tr(String source) { return NativeUiLocale.message(activity, source); }

    private void publish() {
        try {
            JSONObject value = new JSONObject();
            value.put("supported", !BuildConfig.DEBUG); value.put("current_version", BuildConfig.VERSION_NAME);
            value.put("variant", BuildConfig.VARIANT_ID); value.put("edition", UpdatePolicy.edition(BuildConfig.VARIANT_ID));
            value.put("current_code", BuildConfig.VERSION_CODE); value.put("state", state); value.put("message", message);
            value.put("downloaded", downloaded);
            value.put("latest_version", latest == null ? "" : latest.name);
            value.put("latest_code", latest == null ? 0 : latest.code);
            value.put("size", latest == null ? 0 : latest.bytes);
            value.put("update_available", latest != null && latest.code > BuildConfig.VERSION_CODE && latest.minSdk <= Build.VERSION.SDK_INT);
            snapshot = value.toString();
        } catch (Exception ignored) { /* Keep the last complete status. */ }
    }

    void destroy() {
        destroyed = true; generation.incrementAndGet();
        transport.shutdown();
        if (installResultReceiverRegistered) {
            try { activity.unregisterReceiver(installResultReceiver); } catch (Exception ignored) { }
            installResultReceiverRegistered = false;
        }
        dismissDialog(); worker.shutdownNow();
    }
}
