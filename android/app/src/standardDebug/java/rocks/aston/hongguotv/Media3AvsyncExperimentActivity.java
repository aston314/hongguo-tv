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
import androidx.media3.common.Player;
import androidx.media3.common.Format;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.DecoderCounters;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.File;
import java.io.FileOutputStream;
import java.lang.reflect.Field;
import java.nio.charset.StandardCharsets;

/** Debug-only comparator using the unchanged standard package PlayerBridge and Media3, not HTML5. */
@android.annotation.SuppressLint("UnsafeOptInUsageError")
public final class Media3AvsyncExperimentActivity extends Activity {
    private static final String TAG = "HongguoAVSyncTest";
    private static final String SOURCE = "http://127.0.0.1:18763/minireel-proxy/media/";
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final JSONArray samples = new JSONArray();
    private PlayerBridge bridge;
    private WebView web;
    private Field playerField;
    private long startMs;
    private int seconds, cycles, cycleIndex = 1, width, height;
    private double speed;
    private String codec;
    private boolean finished, controls, pauseDone, seekDone;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        if (!BuildConfig.DEBUG || !getPackageName().endsWith(".decoderlab.debug")) { finish(); return; }
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        seconds = getIntent().getIntExtra("seconds", 120);
        cycles = getIntent().getIntExtra("cycles", 1);
        width = getIntent().getIntExtra("width", 1080);
        height = getIntent().getIntExtra("height", 1920);
        controls = getIntent().getBooleanExtra("controls", false);
        codec = "avc".equals(getIntent().getStringExtra("codec")) ? "avc" : "hevc";
        try { speed = Double.parseDouble(getIntent().getStringExtra("speed") == null ? "1.0" : getIntent().getStringExtra("speed")); }
        catch (NumberFormatException e) { finish(); return; }
        if (seconds < 10 || seconds > 1200 || cycles < 1 || cycles > 20 || (long) seconds * cycles > 1200
                || (controls && cycles > 1) || width < 2 || height < 2 || width > 4096 || height > 4096
                || Double.isNaN(speed) || Double.isInfinite(speed) || speed < .5 || speed > 2) { finish(); return; }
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
        bridge = new PlayerBridge(web, holder);
        try {
            playerField = PlayerBridge.class.getDeclaredField("player");
            playerField.setAccessible(true);
            handler.postDelayed(this::start, 1000);
        } catch (ReflectiveOperationException e) { complete("missing_debug_probe", e.toString()); }
    }

    private String clipId() { return "avsync-experiment-" + cycleIndex; }
    private void openClip() throws Exception {
        String source = SOURCE + (cycleIndex % 2 == 1 ? "000000000000000000000001" : "000000000000000000000002") + ".mp4";
        JSONObject request = new JSONObject().put("source", source).put("diagnostic_id", clipId())
                .put("video_codec", "avc".equals(codec) ? "avc1" : "hvc1")
                .put("video_width", width).put("video_height", height)
                .put("start_position", 0).put("paused", false);
        if (cycleIndex > 1) bridge.beginPreservingPlayer(clipId()); else bridge.begin(clipId());
        bridge.play(clipId(), request.toString());
    }
    private void start() {
        if (finished) return;
        try {
            if (web.getWidth() <= 0 || web.getHeight() <= 0) { complete("invalid_surface", "WebView not laid out"); return; }
            bridge.bounds(0f, 0f, 1f, 1f);
            bridge.setPlaybackMode("media3");
            bridge.setDecoderMode("standard");
            bridge.setVolume(.25, false);
            bridge.setSpeed(speed);
            startMs = SystemClock.elapsedRealtime();
            openClip();
            handler.postDelayed(this::sample, 1000);
        } catch (Exception e) { complete("start_failed", e.toString()); }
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
            for (String name : new String[]{"state", "first_frame", "video_decoder", "audio_decoder", "video_mime",
                    "audio_mime", "sample_rate", "channels", "clock_ratio", "render_width", "render_height",
                    "hevc_auto_hardware_first", "error_kind", "error_code"})
                if (diag.has(name)) row.put(name, diag.get(name));
            ExoPlayer p = (ExoPlayer) playerField.get(bridge);
            if (p != null) {
                row.put("time-pos", p.getCurrentPosition() / 1000.0)
                   .put("duration", p.getDuration() / 1000.0).put("buffered_position_s", p.getBufferedPosition() / 1000.0)
                   .put("playing", p.isPlaying()).put("playback_state", p.getPlaybackState())
                   .put("speed", p.getPlaybackParameters().speed).put("volume", p.getVolume());
                Format audio = p.getAudioFormat(), video = p.getVideoFormat();
                if (audio != null) row.put("source_audio_sample_rate", audio.sampleRate);
                if (video != null) row.put("video_width", video.width).put("video_height", video.height)
                        .put("source_fps", video.frameRate).put("video_codec", video.codecs);
                DecoderCounters c = p.getVideoDecoderCounters();
                if (c != null) {
                    c.ensureUpdated();
                    row.put("rendered_frames", c.renderedOutputBufferCount).put("dropped_frames", c.droppedBufferCount)
                       .put("skipped_frames", c.skippedOutputBufferCount)
                       .put("max_consecutive_drops", c.maxConsecutiveDroppedBufferCount);
                }
                // Media3 does not expose the same AV offset property as libmpv.
                // Do not fabricate avsync or call input sample rate actual AudioTrack output.
                if (p.getPlayerError() != null) row.put("error_kind", p.getPlayerError().getErrorCodeName());
            }
            row.put("sample_read_ms", SystemClock.elapsedRealtime() - now);
            samples.put(row); Log.i(TAG, row.toString());
            double pos = row.optDouble("time-pos", -1);
            if (!row.optString("error_kind").isEmpty()) { complete("player_error", row.optString("error_kind")); return; }
            if (controls && !pauseDone && pos >= seconds * .25) {
                pauseDone = true; recordAction("pause_3s", pos); bridge.pause();
                handler.postDelayed(() -> {
                    if (finished) return;
                    try {
                        ExoPlayer active = (ExoPlayer) playerField.get(bridge);
                        samples.put(new JSONObject().put("elapsed_ms", SystemClock.elapsedRealtime() - startMs)
                                .put("cycle", cycleIndex).put("action", "pause_readback")
                                .put("actual_pause", active == null ? JSONObject.NULL : !active.getPlayWhenReady()));
                    } catch (Exception ignored) {}
                }, 1000);
                handler.postDelayed(() -> { if (!finished) { bridge.resume(); handler.postDelayed(this::sample, 1000); } }, 3000);
                return;
            }
            if (controls && !seekDone && pos >= seconds * .5) {
                seekDone = true; recordAction("seek_forward_5s", pos); bridge.seekTo(Math.min(seconds - 2, pos + 5));
                handler.postDelayed(this::sample, 1000);
                return;
            }
            if (pos >= seconds - .75) {
                if (cycleIndex < cycles) {
                    recordAction("next_clip", pos); cycleIndex++; openClip(); handler.postDelayed(this::sample, 1500);
                } else complete("reached_end", "");
                return;
            }
            if (now - startMs > (long)(seconds * cycles * 1000 / speed) + 120000L) { complete("playback_timeout", ""); return; }
            handler.postDelayed(this::sample, 5000);
        } catch (Exception e) { complete("sample_failed", e.toString()); }
    }

    private void complete(String status, String error) {
        if (finished) return; finished = true; handler.removeCallbacksAndMessages(null);
        try {
            JSONObject report = new JSONObject().put("status", status).put("error", error)
                    .put("seconds", seconds).put("speed", speed).put("mode", "standard_media3").put("engine", "media3")
                    .put("codec_requested", codec).put("cycles", cycles).put("controls", controls)
                    .put("android_api", android.os.Build.VERSION.SDK_INT).put("device", android.os.Build.MODEL).put("samples", samples);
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
    @Override protected void onResume() { super.onResume(); if (bridge != null) bridge.onResume(); }
    @Override protected void onPause() { if (bridge != null) bridge.onPause(); super.onPause(); }
    @Override protected void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        if (bridge != null) bridge.destroy();
        if (web != null) web.destroy();
        super.onDestroy();
    }
}
