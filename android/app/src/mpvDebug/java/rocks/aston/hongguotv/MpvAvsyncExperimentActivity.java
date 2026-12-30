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
    private static final String SOURCE = "http://127.0.0.1:18763/minireel-proxy/media/";
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final JSONArray samples = new JSONArray();
    private MpvPlayerBridge bridge;
    private WebView web;
    private long startMs;
    private int seconds, cycles, cycleIndex = 1;
    private boolean controls, pauseDone, seekDone;
    private String mode, codec, correction;
    private boolean correctionApplied, normalSpeedDone, restoreSpeedDone;
    private int overloadWindows;
    private double activeSpeed, lastPosition = -1, lastDrops = -1;
    private boolean hardOverrideApplied;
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
        cycles = getIntent().getIntExtra("cycles", 1);
        controls = getIntent().getBooleanExtra("controls", false);
        if (seconds < 10 || seconds > 1200 || cycles < 1 || cycles > 20 ||
                (long) seconds * cycles > 1200 || (controls && cycles > 1)) { finish(); return; }
        String requestedMode = getIntent().getStringExtra("mode");
        mode = "mpv_software".equals(requestedMode) ? "mpv_software" :
                "mpv_hard".equals(requestedMode) ? "mpv_hard" : "mpv_auto";
        codec = "avc".equals(getIntent().getStringExtra("codec")) ? "avc" : "hevc";
        try { speed = Double.parseDouble(getIntent().getStringExtra("speed") == null ? "1.0" : getIntent().getStringExtra("speed")); }
        catch (NumberFormatException e) { finish(); return; }
        if (Double.isNaN(speed) || Double.isInfinite(speed) || speed < 0.5 || speed > 2.0) { finish(); return; }
        correction = getIntent().getStringExtra("correction");
        if (!"decoder_vo".equals(correction) && !"adaptive_speed".equals(correction) && !"speed_cycle".equals(correction)) correction = "baseline";
        if (!"baseline".equals(correction) && (!"mpv_software".equals(mode) || cycles != 1 || controls || speed != 2.0)) { finish(); return; }
        activeSpeed = speed;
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
            // Only production-supported modes are passed to the real bridge.
            bridge.setDecoderMode("mpv_hard".equals(mode) ? "mpv_auto" : mode);
            bridge.setVolume(0.25, false);
            startMs = SystemClock.elapsedRealtime();
            openClip();
            handler.postDelayed(this::sample, 1000);
        } catch (Exception e) { complete("start_failed", e.toString()); }
    }

    private String clipId() { return "avsync-experiment-" + cycleIndex; }
    private void openClip() throws Exception {
        String source = SOURCE + (cycleIndex % 2 == 1 ? "000000000000000000000001" : "000000000000000000000002") + ".mp4";
        hardOverrideApplied = false; correctionApplied = false; overloadWindows = 0; lastPosition = lastDrops = -1; activeSpeed = speed;
        JSONObject request = new JSONObject().put("source", source).put("diagnostic_id", clipId())
                .put("speed", speed).put("start_position", 0).put("paused", false);
        bridge.begin(clipId());
        bridge.play(clipId(), request.toString());
    }

    private void recordAction(String action, double pos) throws Exception {
        samples.put(new JSONObject().put("elapsed_ms", SystemClock.elapsedRealtime() - startMs)
                .put("cycle", cycleIndex).put("action", action).put("time-pos", pos));
        Log.i(TAG, "ACTION " + action + " cycle=" + cycleIndex + " pos=" + pos);
    }

    private void sample() {
        if (finished) return;
        long now = SystemClock.elapsedRealtime();
        try {
            JSONObject row = new JSONObject().put("elapsed_ms", now - startMs).put("cycle", cycleIndex);
            JSONObject diag = new JSONObject(bridge.diagnostics());
            if (!clipId().equals(diag.optString("diagnostic_id"))) {
                if (now - startMs > (long)(seconds * cycles * 1000 / speed) + 120000L) complete("playback_timeout", "waiting_current_clip");
                else handler.postDelayed(this::sample, 1000);
                return;
            }
            for (String name : new String[]{"state", "output_ready", "surface_visible", "surface_attached", "software_fallback", "fallback_reason", "error_kind"})
                if (diag.has(name)) row.put(name, diag.get(name));
            MPVLib p = (MPVLib) playerField.get(bridge);
            if (p != null) {
                // Test-only forced-hardware request: production exposes only auto/soft.
                // Change the active MPV option exactly once, then seek back to the beginning.
                // Its actual hwdec-current is recorded independently and may still be software.
                if ("mpv_hard".equals(mode) && !hardOverrideApplied
                        && diag.optBoolean("output_ready")) {
                    hardOverrideApplied = true;
                    p.setPropertyString("hwdec", "mediacodec-copy");
                    bridge.seekTo(0);
                    samples.put(new JSONObject().put("elapsed_ms", now - startMs)
                            .put("cycle", cycleIndex).put("debug_transition", "request_mediacodec_copy_seek_zero"));
                    handler.postDelayed(this::sample, 5000);
                    return;
                }
                if ("decoder_vo".equals(correction) && !correctionApplied && diag.optBoolean("output_ready")) {
                    correctionApplied = true;
                    p.setPropertyString("framedrop", "decoder+vo");
                    bridge.seekTo(0);
                    samples.put(new JSONObject().put("elapsed_ms", now - startMs).put("cycle", cycleIndex)
                            .put("debug_transition", "framedrop_decoder_vo").put("actual_framedrop", p.getPropertyString("framedrop")));
                    handler.postDelayed(this::sample, 5000);
                    return;
                }
                row.put("hard_override_applied", hardOverrideApplied);
                // Synchronous production JNI calls stay on the main thread.
                for (String name : new String[]{"avsync", "audio-pts", "time-pos", "total-avsync-change",
                        "frame-drop-count", "decoder-frame-drop-count", "demuxer-cache-duration",
                        "audio-out-params/samplerate", "audio-params/samplerate", "duration", "speed", "audio-delay", "estimated-vf-fps", "container-fps", "video-dec-params/w", "video-dec-params/h"}) {
                    Double value = p.getPropertyDouble(name);
                    if (value != null && !Double.isNaN(value) && !Double.isInfinite(value)) row.put(name, value);
                }
                for (String name : new String[]{"current-ao", "current-vo", "hwdec", "hwdec-current", "video-sync", "framedrop", "video-format", "video-codec", "video-dec-params/pixelformat", "audio-codec"})
                    row.put(name, p.getPropertyString(name));
                for (String name : new String[]{"pause", "paused-for-cache", "core-idle", "eof-reached", "vo-configured", "mute", "seeking"})
                    row.put(name, p.getPropertyBoolean(name));
            }
            row.put("sample_read_ms", SystemClock.elapsedRealtime() - now);
            samples.put(row);
            Log.i(TAG, row.toString());
            double pos = row.optDouble("time-pos", -1);
            if ("adaptive_speed".equals(correction)) observeOverload(row, pos);
            if ("speed_cycle".equals(correction) && !normalSpeedDone && pos >= seconds * .25) {
                normalSpeedDone = true; bridge.setSpeed(1.0); recordAction("speed_normal", pos);
            } else if ("speed_cycle".equals(correction) && normalSpeedDone && !restoreSpeedDone && pos >= seconds * .65) {
                restoreSpeedDone = true; bridge.setSpeed(2.0); recordAction("speed_restore", pos);
            }
            if (row.has("error_kind")) { complete("player_error", row.optString("error_kind")); return; }
            if (controls && !pauseDone && pos >= seconds * .25) {
                pauseDone = true;
                recordAction("pause_3s", pos);
                bridge.pause();
                handler.postDelayed(() -> {
                    if (finished) return;
                    try {
                        MPVLib active = (MPVLib) playerField.get(bridge);
                        samples.put(new JSONObject().put("elapsed_ms", SystemClock.elapsedRealtime() - startMs)
                                .put("cycle", cycleIndex).put("action", "pause_readback")
                                .put("actual_pause", active == null ? JSONObject.NULL : active.getPropertyBoolean("pause")));
                    } catch (Exception ignored) {}
                }, 1000);
                handler.postDelayed(() -> {
                    if (finished) return;
                    bridge.resume();
                    handler.postDelayed(this::sample, 1000);
                }, 3000);
                return;
            }
            if (controls && !seekDone && pos >= seconds * .5) {
                seekDone = true;
                recordAction("seek_forward_5s", pos);
                bridge.seekTo(Math.min(seconds - 2, pos + 5));
                handler.postDelayed(this::sample, 1000);
                return;
            }
            if (pos >= seconds - 0.75) {
                if (cycleIndex < cycles) {
                    recordAction("next_clip", pos);
                    cycleIndex++;
                    openClip();
                    handler.postDelayed(this::sample, 1500);
                } else complete("reached_end", "");
                return;
            }
            if (now - startMs > (long)(seconds * cycles * 1000 / speed) + 120000L) { complete("playback_timeout", ""); return; }
            handler.postDelayed(this::sample, 5000);
        } catch (Exception e) { complete("sample_failed", e.toString()); }
    }

    private void observeOverload(JSONObject row, double pos) throws Exception {
        double drops = row.optDouble("frame-drop-count", -1);
        double drift = Math.abs(row.optDouble("avsync", Double.NaN));
        double fps = row.optDouble("container-fps", 30);
        boolean stable = row.optBoolean("output_ready") && "no".equals(row.optString("hwdec-current"))
                && row.has("audio-pts") && !row.optBoolean("pause") && !row.optBoolean("paused-for-cache")
                && !row.optBoolean("core-idle") && !row.optBoolean("seeking") && !row.optBoolean("eof-reached");
        boolean window = stable && lastPosition >= 0 && pos > lastPosition && drops >= lastDrops && lastDrops >= 0
                && Math.abs(row.optDouble("speed", -1) - activeSpeed) < 0.01;
        boolean overload = window && drift >= 0.2 && drops - lastDrops > 0.25 * fps * (pos - lastPosition);
        overloadWindows = overload ? overloadWindows + 1 : 0;
        lastPosition = stable ? pos : -1;
        lastDrops = stable ? drops : -1;
        if (overloadWindows >= 2 && activeSpeed > 1.0) {
            double previous = activeSpeed;
            activeSpeed = activeSpeed > 1.5 ? 1.5 : 1.0;
            bridge.setSpeed(activeSpeed);
            samples.put(new JSONObject().put("elapsed_ms", SystemClock.elapsedRealtime() - startMs).put("cycle", cycleIndex)
                    .put("action", "reduce_speed").put("time-pos", pos).put("previous_speed", previous).put("new_speed", activeSpeed));
            overloadWindows = 0;
            lastPosition = lastDrops = -1;
        }
    }

    private void complete(String status, String error) {
        if (finished) return;
        finished = true;
        handler.removeCallbacksAndMessages(null);
        try {
            JSONObject report = new JSONObject().put("status", status).put("error", error)
                    .put("seconds", seconds).put("correction", correction).put("speed", speed).put("mode", mode).put("codec_requested", codec).put("engine", "mpv").put("cycles", cycles).put("controls", controls)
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
