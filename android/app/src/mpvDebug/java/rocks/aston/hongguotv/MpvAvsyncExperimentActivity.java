package rocks.aston.hongguotv;

import android.app.Activity;
import android.graphics.Color;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;
import android.view.WindowManager;
import android.webkit.WebView;
import android.widget.FrameLayout;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.File;
import java.io.FileOutputStream;
import java.lang.reflect.Field;
import java.nio.charset.StandardCharsets;

/** Debug-only test: the unmodified 212 adapter owns its own real SurfaceView and audio output. */
public final class MpvAvsyncExperimentActivity extends Activity {
    private static final String TAG = "HongguoAVSyncTest";
    private static final String SOURCE = "http://127.0.0.1:18763/minireel-proxy/media/000000000000000000000001.mp4";
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final JSONArray samples = new JSONArray();
    private MpvPlayerBridge bridge;
    private WebView web;
    private long startMs;
    private int seconds;
    private String mode;
    private double speed;
    private boolean finished;
    private Field playerField;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        if (!BuildConfig.DEBUG || !getPackageName().endsWith(".avsync.debug")) {
            finish();
            return;
        }
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        seconds = getIntent().getIntExtra("seconds", 120);
        if (seconds < 10 || seconds > 1200) { finish(); return; }
        mode = "mpv_software".equals(getIntent().getStringExtra("mode")) ? "mpv_software" : "mpv_auto";
        try { speed = Double.parseDouble(getIntent().getStringExtra("speed") == null ? "1.0" : getIntent().getStringExtra("speed")); }
        catch (NumberFormatException e) { finish(); return; }
        if (!Double.isFinite(speed) || speed < 0.5 || speed > 2.0) { finish(); return; }
        new File(getFilesDir(), "mpv-avsync.json").delete();
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);
        FrameLayout holder = new FrameLayout(this);
        root.addView(holder, new FrameLayout.LayoutParams(-1, -1));
        web = new WebView(this);
        web.setBackgroundColor(Color.TRANSPARENT);
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setAllowFileAccess(false);
        web.getSettings().setAllowContentAccess(false);
        root.addView(web, new FrameLayout.LayoutParams(-1, -1));
        setContentView(root);
        web.loadDataWithBaseURL(null, "<html><body style='background:transparent'></body></html>", "text/html", "UTF-8", null);
        bridge = new MpvPlayerBridge(web, holder);
        try {
            playerField = MpvPlayerBridge.class.getDeclaredField("player");
            playerField.setAccessible(true);
            handler.postDelayed(this::start, 1000);
        } catch (ReflectiveOperationException e) { complete("missing_debug_probe", e.toString()); }
    }

    private void start() {
        if (finished) return;
        try {
            if (web.getWidth() <= 0 || web.getHeight() <= 0) { complete("invalid_surface", "WebView not laid out"); return; }
            bridge.bounds(0f, 0f, 1f, 1f);
            bridge.setDecoderMode(mode);
            bridge.setVolume(0.25, false);
            JSONObject request = new JSONObject().put("source", SOURCE).put("diagnostic_id", "avsync-experiment")
                    .put("speed", speed).put("start_position", 0).put("paused", false);
            bridge.play("avsync-experiment", request.toString());
            startMs = SystemClock.elapsedRealtime();
            handler.postDelayed(this::sample, 1000);
        } catch (Exception e) { complete("start_failed", e.toString()); }
    }

    private void sample() {
        if (finished) return;
        long now = SystemClock.elapsedRealtime();
        try {
            JSONObject row = new JSONObject().put("elapsed_ms", now - startMs);
            JSONObject diag = new JSONObject(bridge.diagnostics());
            for (String name : new String[]{"state", "output_ready", "surface_visible", "surface_attached", "software_fallback", "fallback_reason", "error_kind"})
                if (diag.has(name)) row.put(name, diag.get(name));
            MPVLib p = (MPVLib) playerField.get(bridge);
            if (p != null) {
                // Synchronous production JNI calls stay on the main thread.
                for (String name : new String[]{"avsync", "audio-pts", "time-pos", "total-avsync-change",
                        "frame-drop-count", "decoder-frame-drop-count", "demuxer-cache-duration",
                        "audio-out-params/samplerate", "duration", "speed", "audio-delay", "estimated-vf-fps", "container-fps"}) {
                    Double value = p.getPropertyDouble(name);
                    if (value != null && !Double.isNaN(value) && !Double.isInfinite(value)) row.put(name, value);
                }
                for (String name : new String[]{"current-ao", "current-vo", "hwdec-current", "video-sync", "framedrop", "video-format"})
                    row.put(name, p.getPropertyString(name));
                for (String name : new String[]{"pause", "paused-for-cache", "core-idle", "eof-reached", "vo-configured", "mute", "seeking"})
                    row.put(name, p.getPropertyBoolean(name));
            }
            row.put("sample_read_ms", SystemClock.elapsedRealtime() - now);
            samples.put(row);
            Log.i(TAG, row.toString());
            double pos = row.optDouble("time-pos", -1);
            if (row.has("error_kind")) { complete("player_error", row.optString("error_kind")); return; }
            if (pos >= seconds - 0.75) { complete("reached_end", ""); return; }
            if (now - startMs > (long)(seconds * 1000 / speed) + 120000L) { complete("playback_timeout", ""); return; }
            handler.postDelayed(this::sample, 5000);
        } catch (Exception e) { complete("sample_failed", e.toString()); }
    }

    private void complete(String status, String error) {
        if (finished) return;
        finished = true;
        handler.removeCallbacksAndMessages(null);
        try {
            JSONObject report = new JSONObject().put("status", status).put("error", error)
                    .put("seconds", seconds).put("speed", speed).put("mode", mode)
                    .put("android_api", android.os.Build.VERSION.SDK_INT)
                    .put("device", android.os.Build.MODEL).put("samples", samples);
            File output = new File(getFilesDir(), "mpv-avsync.json");
            File temporary = new File(getFilesDir(), "mpv-avsync.json.tmp");
            try (FileOutputStream stream = new FileOutputStream(temporary)) {
                stream.write(report.toString(2).getBytes(StandardCharsets.UTF_8));
            }
            if (!temporary.renameTo(output)) throw new IllegalStateException("cannot finalize result");
            Log.i(TAG, "RESULT " + status);
        } catch (Exception e) { Log.e(TAG, "write failed", e); }
        if (bridge != null) bridge.pause();
    }
    @Override protected void onPause() {
        if (bridge != null) bridge.onPause();
        super.onPause();
    }
    @Override protected void onResume() {
        super.onResume();
        if (bridge != null) bridge.onResume();
    }
    @Override protected void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        if (bridge != null) bridge.destroy();
        if (web != null) web.destroy();
        super.onDestroy();
    }
}
