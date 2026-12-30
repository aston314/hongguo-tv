package rocks.aston.hongguotv;

import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.SurfaceHolder;
import android.view.SurfaceView;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.widget.FrameLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.app.AlertDialog;
import android.app.ActivityManager;
import android.content.Context;
import android.content.SharedPreferences;
import org.json.JSONObject;

/** One libmpv client with explicit event fences between playback sessions. */
public final class MpvPlayerBridge implements NativePlayerAdapter, SurfaceHolder.Callback {
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final WebView web;
    private final PortraitBackdropCapture portraitBackdrop;
    private final FrameLayout holder;
    private final SurfaceView surface;
    private final SharedPreferences preferences;
    private final MpvDecodeMemory decodeMemory;
    private final MpvGreenFrameProbe greenFrameProbe = new MpvGreenFrameProbe();
    // Bridge calls may arrive from WebView threads while all player state is
    // serialized onto the main thread.
    private volatile Session session;
    private MPVLib player;
    // Isolated diagnostic branch only: never available in a production package.
    private String decoderLabHwdec = "";
    private boolean enhancedScaling;
    private boolean hardwareInPlaceDisabled;
    private volatile boolean inPlaceReplaceAvailable;
    private boolean playerSurfaceAttached;
    private boolean playerQuiescent = true;
    private final MpvTransitionState<Session> transition = new MpvTransitionState<>();
    private MPVLib stoppingPlayer;
    private final MpvStopFence stopFence = new MpvStopFence();
    private long stopCommandSequence;
    private Runnable stopTimeout;
    private long stopFenceStartedAt;
    private long lastStopFenceMs;
    private volatile long generation;
    private boolean destroyed, background, surfaceReady, stopped;
    private Runnable releaseStopped;
    private long surfaceEpoch, stopSurfaceEpoch = -1;
    private double volume = 1, speed = 1;
    private boolean muted = true;
    private float left, top, width, height;
    private volatile String diagnostic = "{\"engine\":\"mpv\"}";

    private interface SessionAction { void run(Session target); }

    private static final class Session {
        final long generation;
        final String id, source, diagnosticId;
        final JSONObject data;
        final MpvDecodeMode mode;
        final MpvOutputState output = new MpvOutputState();
        MPVLib player;
        boolean outputReady, wantsPlay, terminal, completedEof, pendingSeek, inPlaceReplacement, pauseAfterFirstFrame;
        boolean softwareFallback;
        boolean softwareSpeedFrameDrop, softwareSpeedFrameDropRejected;
        boolean experimentalHardwareReplace;
        // Per-source state: the shared libmpv client must not carry this ratio
        // or its detection budget across manual/automatic episode changes.
        String portraitAspectOverride = "";
        int portraitAspectWidth, portraitAspectHeight, portraitAspectChecks;
        int greenProbes, greenStreak, stallStrikes;
        long dropSampleAt, dropBase;
        long position, duration;
        long loadRequestedAt, fileLoadedAt, outputReadyAt;
        long surfaceEpoch = -1;
        long fileEntryId = -1;
        final MpvSourceSwitchState sourceSwitch = new MpvSourceSwitchState();
        String decoder = "", pixelFormat = "", fallbackReason = "", state = "preparing";
        String errorKind = "";
        int errorCode;
        Runnable timeout, startupProgress;
        Session(long generation, String id, String source, JSONObject data, MpvDecodeMode mode) {
            this.generation = generation;
            this.id = id; this.source = source; this.data = data;
            String diagnosticId = data.optString("diagnostic_id", "");
            this.diagnosticId = diagnosticId.matches("[A-Za-z0-9_-]{1,120}") ? diagnosticId : "";
            this.mode = mode;
            wantsPlay = !data.optBoolean("paused", false);
            position = PlaybackStart.positionMs(data.optDouble("start_position", 0), false);
        }
    }

    MpvPlayerBridge(WebView web, FrameLayout holder) {
        this.web = web; this.holder = holder;
        portraitBackdrop = new PortraitBackdropCapture(web);
        preferences = web.getContext().getSharedPreferences("hongguo_mpv_playback", Context.MODE_PRIVATE);
        decodeMemory = new MpvDecodeMemory(preferences.getString(MpvDecodeMemory.STORAGE_KEY, null));
        surface = new SurfaceView(web.getContext());
        surface.setFocusable(false);
        surface.getHolder().addCallback(this);
        holder.addView(surface, new FrameLayout.LayoutParams(-1, -1));
        // Keep the SurfaceView alive between sources. Alpha hides the native
        // layer while the shared libmpv client is fenced between sources.
        holder.setVisibility(View.VISIBLE);
        holder.setAlpha(0f);
        web.addOnLayoutChangeListener((v,l,t,r,b,ol,ot,or,ob) -> applyBoundsWhenIdle());
        handler.postDelayed(progress, 500);
    }

    @JavascriptInterface public boolean isAvailable() { return true; }
    @JavascriptInterface public boolean canReplaceInPlace() { return inPlaceReplaceAvailable; }
    @JavascriptInterface public String engine() { return "mpv"; }
    @JavascriptInterface public boolean portraitBackdropSupported() { return PortraitBackdropCapture.supported(); }
    @JavascriptInterface public void capturePortraitBackdrop(String id, String ticket) {
        if (!PortraitBackdropGeometry.validRequest(id, ticket)) return;
        handler.post(() -> {
            final Session target = session;
            final long epoch = surfaceEpoch;
            if (target == null || !target.id.equals(id) || !target.outputReady) return;
            portraitBackdrop.request(surface, id, ticket,
                target.output.height > 0 ? (double) target.output.width / target.output.height : 0,
                () -> current(target) && target.outputReady && target.wantsPlay && !background
                    && target.surfaceEpoch == epoch && surfaceEpoch == epoch && playerSurfaceAttached);
        });
    }
    @JavascriptInterface public String diagnostics() { return diagnostic; }
    @JavascriptInterface public void requestDiagnosticSample(String diagnosticId) {
        // The WebView requests a snapshot only when opening/refreshing the
        // diagnostics panel. Never enable trace on the normal progress timer.
        handler.post(() -> {
            Session target = session;
            if (target == null || !current(target) || target.player == null || !target.diagnosticId.equals(diagnosticId)) return;
            guarded(target, () -> {
                String hardware = property(target.player, "hwdec-current");
                if ("mediacodec-copy".equals(hardware)) {
                    target.player.requestMediaCodecSample();
                    updateDiagnostic(target, null);
                }
            });
        });
    }
    @JavascriptInterface public String decoderMode() { return MpvDecodeMode.stored(preferences.getString("mpv_decode_mode", null)).id; }
    @JavascriptInterface public boolean safeStart() { return false; }
    @JavascriptInterface public void setDecoderMode(String value) {
        MpvDecodeMode mode = MpvDecodeMode.requested(value);
        if (mode != null) {
            preferences.edit().putString("mpv_decode_mode", mode.id)
                .remove(MpvDecodeMemory.STORAGE_KEY).apply();
            handler.post(() -> {
                decodeMemory.clear();
                inPlaceReplaceAvailable = false;
            });
        }
    }

    @JavascriptInterface public void showLicenses() {
        handler.post(() -> {
            if (destroyed) return;
            try (java.io.InputStream input = web.getContext().getAssets().open("mpv-notices.txt")) {
                java.io.ByteArrayOutputStream bytes = new java.io.ByteArrayOutputStream();
                byte[] buffer = new byte[8192]; int count;
                while ((count = input.read(buffer)) != -1) bytes.write(buffer, 0, count);
                TextView text = new TextView(web.getContext());
                text.setText(bytes.toString("UTF-8")); text.setTextSize(16); text.setPadding(24,24,24,24);
                ScrollView scroll = new ScrollView(web.getContext()); scroll.setFocusable(true); scroll.addView(text);
                new AlertDialog.Builder(web.getContext()).setTitle("MPV 开源许可")
                    .setView(scroll).setPositiveButton("关闭", (dialog, which) -> dialog.dismiss()).show();
            } catch (java.io.IOException ignored) {
                new AlertDialog.Builder(web.getContext()).setMessage("许可文件暂时无法读取，请查看对应版本的库源码附件。")
                    .setPositiveButton("关闭", null).show();
            }
        });
    }

    @JavascriptInterface public void play(String id, String payload) {
        if (id == null || !id.matches("[A-Za-z0-9_-]{1,80}") || payload == null || payload.length() > 65536) return;
        try {
            JSONObject data = new JSONObject(payload);
            String source = data.optString("source");
            handler.post(() -> {
                if (destroyed) return;
                requestPlay(id, source, data);
            });
        } catch (Exception ignored) {
            handler.post(() -> send(id, "error", new JSONObject()));
        }
    }

    private void requestPlay(String id, String source, JSONObject data) {
        if (stopFence.isActive()) {
            transition.queue(new Session(generation, id, source, data, MpvDecodeMode.stored(decoderMode())));
            return;
        }
        if (session == null && (player == null || playerQuiescent)) {
            generation++;
            installSession(new Session(generation, id, source, data, MpvDecodeMode.stored(decoderMode())));
            return;
        }
        Session old = session;
        MpvDecodeMode nextMode = MpvDecodeMode.stored(decoderMode());
        if (MediaUrlPolicy.valid(source) && old != null && !old.source.equals(source)
                && mayReplaceInPlace(old, nextMode)) {
            generation++;
            replaceInPlace(old, new Session(generation, id, source, data, nextMode));
            return;
        }
        if(MediaUrlPolicy.valid(source)&&old!=null&&!old.source.equals(source)&&canExperimentHardwareReplace(old,nextMode,data)){
            generation++;
            Session next=new Session(generation,id,source,data,nextMode);
            next.experimentalHardwareReplace=true;
            android.util.Log.i("HongguoTV-MPV","Prepared hardware in-place transition");
            replaceInPlace(old,next);
            return;
        }
        requestStop(id, source, data);
    }

    private boolean canExperimentHardwareReplace(Session old,MpvDecodeMode nextMode,JSONObject data){
        if(old.player==null||old.mode!=MpvDecodeMode.AUTOMATIC||nextMode!=old.mode)return false;
        try{
            boolean allowed=MpvSourceTransitionPolicy.experimentalHardwareEligible(BuildConfig.DEBUG,android.os.Build.VERSION.SDK_INT,
                android.os.Build.MANUFACTURER,android.os.Build.MODEL,android.os.Build.DEVICE,hardwareInPlaceDisabled,old.softwareFallback,
                data.optBoolean("prepared_episode",false),property(old.player,"hwdec-current"),
                property(old.player,"video-codec"),data.optString("video_codec",""),
                old.output.width,old.output.height,data.optInt("video_width"),data.optInt("video_height"));
            return allowed&&mayReplaceInPlace(old,nextMode,true);
        }catch(RuntimeException ignored){return false;}
    }

    private boolean mayReplaceInPlace(Session old, MpvDecodeMode nextMode) {
        return mayReplaceInPlace(old,nextMode,false);
    }
    private boolean mayReplaceInPlace(Session old, MpvDecodeMode nextMode,boolean experimentalHardware) {
        boolean currentReady = session == old && !destroyed && old.generation == generation
            && (!old.terminal || old.completedEof) && old.errorKind.isEmpty()
            && old.fileEntryId >= 0 && old.output.loaded && old.outputReady;
        boolean samePlayerAndSurface = old.player != null && old.player == player
            && old.output.attached && playerSurfaceAttached && !playerQuiescent
            && old.surfaceEpoch == surfaceEpoch && surfaceAvailable();
        return MpvSourceTransitionPolicy.mayReplaceInPlace(
            old.mode, nextMode, currentReady, samePlayerAndSurface,
            stopFence.isActive(), background,experimentalHardware);
    }

    private void replaceInPlace(Session old, Session target) {
        cancelStartupProgress(old);
        if (old.timeout != null) handler.removeCallbacks(old.timeout);
        old.terminal = true;
        old.player = null;
        session = target;
        target.player = player;
        target.inPlaceReplacement = true;
        inPlaceReplaceAvailable = false;
        lastStopFenceMs = 0;
        target.sourceSwitch.inheritRetiredEntries(old.sourceSwitch);
        target.sourceSwitch.begin(old.fileEntryId);
        // A completed EOF is already a trustworthy source boundary. The
        // corresponding END_FILE may have been filtered by the old session's
        // terminal guard before the WebView asks for the next episode.
        if (old.output.endFileSeen || old.completedEof)
            target.sourceSwitch.notePreviousEndFile(old.fileEntryId);
        target.output.attached = playerSurfaceAttached;
        target.surfaceEpoch = surfaceEpoch;
        target.pendingSeek = target.position > 0;
        android.graphics.Rect frame = surface.getHolder().getSurfaceFrame();
        surfaceSize(target, frame.width(), frame.height());
        double rate = target.data.optDouble("speed", speed);
        if (finite(rate) && rate > 0 && rate <= 4) speed = rate;
        holder.setVisibility(View.VISIBLE);
        holder.setAlpha(1f);
        armTimeout(target);
        event(target, "buffering", null);
        try {
            target.player.setPropertyString("android-surface-size", frame.width() + "x" + frame.height());
            target.player.setPropertyString("framedrop", MpvSoftwareSpeedFrameDropPolicy.option(false));
            target.player.setPropertyString("hwdec", activeHwdec(target));
            target.player.setPropertyString("video-aspect-override", "no");
            target.player.setPropertyString("force-window", "yes");
            target.player.setPropertyBoolean("mute", muted);
            target.player.setPropertyDouble("volume", volume * 100);
            target.player.setPropertyDouble("speed", speed);
            target.player.setPropertyBoolean("pause", true);
            target.loadRequestedAt = SystemClock.uptimeMillis();
            target.player.command(new String[]{"loadfile", target.source, "replace"});
            target.output.openRequested = true;
            playerQuiescent = false;
        } catch (LinkageError | RuntimeException failure) {
            fail(target, "source_replace");
        }
    }

    private void installSession(Session target) {
        Boolean playIntent = transition.takePlayIntent();
        if (playIntent != null) {
            target.wantsPlay = playIntent;
        }
        session = target;
        if (!MediaUrlPolicy.valid(target.source)) { fail(target, "source"); return; }
        // Apply the latest geometry before attaching a native player. During a
        // fenced source replacement, WebView can report bounds while the old
        // Surface is still stopping; applying them here keeps that resize
        // away from the new libmpv/Surface binding window.
        if (!applyBounds()) { fail(target, "display"); return; }
        double rate = target.data.optDouble("speed", speed);
        if (finite(rate) && rate > 0 && rate <= 4) speed = rate;
        holder.setVisibility(View.VISIBLE);
        holder.setAlpha(1f);
        armTimeout(target);
        event(target, "buffering", null);
        start(target);
    }

    private boolean current(Session target) {
        return target != null && !destroyed && session == target
            && target.generation == generation && !target.terminal;
    }
    private void start(Session target) {
        if (background && stopped) return;
        if (!MpvStartPolicy.mayStart(current(target), target.player != null,
                surface.getHolder().getSurface().isValid())) return;
        try {
            MPVLib active = ensurePlayer();
            if (active == null) { fail(target, "initialization"); return; }
            target.player = active;
            if (!playerSurfaceAttached) {
                active.attachSurface(surface.getHolder().getSurface());
                playerSurfaceAttached = true;
            }
            target.output.attached = playerSurfaceAttached;
            target.surfaceEpoch = surfaceEpoch;
            android.graphics.Rect frame = surface.getHolder().getSurfaceFrame();
            surfaceSize(target, frame.width(), frame.height());
            active.setPropertyString("android-surface-size", frame.width() + "x" + frame.height());
            active.setPropertyString("framedrop", MpvSoftwareSpeedFrameDropPolicy.option(false));
            active.setPropertyString("hwdec", activeHwdec(target));
            active.setPropertyString("video-aspect-override", "no");
            target.pendingSeek = target.position > 0;
            active.setPropertyString("force-window", "yes");
            active.setPropertyBoolean("mute", muted);
            active.setPropertyDouble("volume", volume * 100);
            active.setPropertyDouble("speed", speed);
            // Match MiniReel's open(play: false): a new source must not emit
            // audio while its demuxer and video output are being replaced.
            // FILE_LOADED below is the only point at which the play intent is
            // applied to this session.
            active.setPropertyBoolean("pause", true);
            // The previous source reached the stop fence before this loadfile.
            target.loadRequestedAt = SystemClock.uptimeMillis();
            active.command(new String[]{"loadfile", target.source, "replace"});
            target.output.openRequested = true;
            playerQuiescent = false;
        } catch (LinkageError | RuntimeException failure) { fail(target, "initialization"); }
    }

    /** Create/configure the player client, retained across fenced source changes. */
    private MPVLib ensurePlayer() {
        if (player != null) return player;
        final MPVLib active = MPVLib.create(web.getContext());
        if (active == null) return null;
        try {
            // Match media_kit's safe automatic Android path. Users can retain
            // software decoding if their vendor decoder produces bad frames.
            option(active, "config", "no"); option(active, "terminal", "no");
            option(active, "vo", "gpu"); option(active, "gpu-context", "android");
            option(active, "opengl-es", "yes");
            option(active, "hwdec", requestedHwdec(MpvDecodeMode.stored(decoderMode()), false));
            option(active, "keepaspect", "yes"); option(active, "panscan", "0");
            option(active, "video-align-x", "0"); option(active, "video-align-y", "0");
            ActivityManager manager = (ActivityManager) web.getContext().getSystemService(Context.ACTIVITY_SERVICE);
            long totalMem = 0;
            if (manager != null) {
                try {
                    ActivityManager.MemoryInfo memory = new ActivityManager.MemoryInfo();
                    manager.getMemoryInfo(memory);
                    totalMem = memory.totalMem;
                } catch (RuntimeException ignored) { /* conservative scaler for unknown memory */ }
            }
            enhancedScaling = MpvRenderQualityPolicy.enhanced(android.os.Build.VERSION.SDK_INT,
                    manager == null || manager.isLowRamDevice(), totalMem);
            // A build/GPU that rejects a quality option must still be able to play.
            try {
                option(active, "scale", MpvRenderQualityPolicy.upscale(enhancedScaling));
                option(active, "dscale", MpvRenderQualityPolicy.downscale(enhancedScaling));
                option(active, "correct-downscaling", MpvRenderQualityPolicy.correctDownscaling(enhancedScaling));
            } catch (IllegalStateException rejectedQuality) {
                if (!enhancedScaling) throw rejectedQuality;
                enhancedScaling = false;
                option(active, "scale", "bilinear"); option(active, "dscale", "bilinear");
                option(active, "correct-downscaling", "no");
            }
            option(active, "dither", "no");
            option(active, "linear-downscaling", "no"); option(active, "sigmoid-upscaling", "no");
            // Keep 48 kHz output without applying a device-specific timing offset globally.
            option(active, "ao", "audiotrack,opensles"); option(active, "audiotrack-pcm-float", "no");
            option(active, "audio-samplerate", "48000");
            option(active, "audio-delay", "0");
            option(active, "keep-open", "yes"); option(active, "idle", "yes");
            option(active, "force-window", "no"); option(active, "osd-level", "0");
            option(active, "input-default-bindings", "no"); option(active, "input-vo-keyboard", "no");
            option(active, "sid", "no"); option(active, "cache", "yes");
            option(active, "demuxer-max-bytes", "32MiB"); option(active, "demuxer-max-back-bytes", "8MiB");
            option(active, "network-timeout", "15");
            player = active;
            active.addObserver(new MPVLib.EventObserver() {
                private void post(SessionAction action) {
                    if (stopFence.isActive() && stoppingPlayer == active) {
                        stopFence.onEvent();
                        return;
                    }
                    // Capture the session when libmpv delivers the callback.
                    // Reading the mutable field later can attribute a delayed
                    // old-source event to a newer card.
                    final Session observed = session;
                    final long observedGeneration = generation;
                    handler.post(() -> {
                        // Check the identity and generation before entering
                        // any callback body. The second current() check in
                        // guarded() remains the final guard if another main
                        // thread transition happened before execution.
                        if (observed == null || observed.generation != observedGeneration
                                || observed.terminal || session != observed || observed.player != active) return;
                        guarded(observed, () -> action.run(observed));
                    });
                }
                @Override public void error() { post(target -> fail(target, "native_event")); }
                @Override public void outputMessage(int component, int level) {
                    post(target -> { target.output.message(component, level); updateDiagnostic(target, null); });
                }
                @Override public void startFile(long playlistEntryId) {
                    final Session observed = session;
                    handler.post(() -> {
                        Session target = session;
                        // START_FILE can already be in the Java queue when the
                        // WebView requests the replacement. It belongs to the
                        // retired source and must not force a healthy switch
                        // onto the stop-fence path.
                        if (target != null && target.inPlaceReplacement
                                && target.sourceSwitch.isPreviousEntry(playlistEntryId)) return;
                        if (observed == null || observed.generation != generation || observed.terminal
                                || session != observed || observed.player != active) return;
                        if (!target.sourceSwitch.onStartFile(playlistEntryId)) {
                            if (target.inPlaceReplacement)
                                requestStop(target.id, target.source, target.data);
                            return;
                        }
                        target.fileEntryId = playlistEntryId;
                    });
                }
                @Override public void endFile(int reason, int error, long playlistEntryId) {
                    if (stopFence.isActive() && stoppingPlayer == active) {
                        stopFence.onEndFile();
                        return;
                    }
                    final Session observed = session;
                    handler.post(() -> {
                        Session target = session;
                        // Preserve the old-entry boundary even if the event
                        // was polled before replaceInPlace() advanced the
                        // session generation. No business state is taken from
                        // this late event.
                        if (target != null && target.inPlaceReplacement
                                && target.sourceSwitch.isPreviousEntry(playlistEntryId)) {
                            target.sourceSwitch.notePreviousEndFile(playlistEntryId);
                            return;
                        }
                        if (observed == null || observed.generation != generation || observed.terminal
                                || session != observed || observed.player != active) return;
                        if (target.inPlaceReplacement && playlistEntryId < 0) {
                            requestStop(target.id, target.source, target.data);
                            return;
                        }
                        if (target.sourceSwitch.isPreviousEntry(playlistEntryId)) {
                            target.sourceSwitch.notePreviousEndFile(playlistEntryId);
                            return;
                        }
                        if (target.inPlaceReplacement && !target.sourceSwitch.acceptsEndFile(playlistEntryId)) {
                            return;
                        }
                        if (playlistEntryId >= 0 && target.fileEntryId >= 0
                                && playlistEntryId != target.fileEntryId) return;
                        if (!target.sourceSwitch.acceptsEndFile(playlistEntryId)) return;
                        target.output.endFileSeen = true;
                        target.output.endFileReason = reason;
                        target.output.endFileError = error;
                        updateDiagnostic(target, null);
                        if (target.inPlaceReplacement) {
                            if (reason == 4 || error < 0) fail(target, "media", error);
                            return;
                        }
                        // Preserve the existing readiness gate. Early errors
                        // stay visible in diagnostics and follow the existing
                        // timeout path instead of changing playback timing.
                        if (!target.output.loaded || target.inPlaceReplacement) return;
                        if (reason == 0 && target.outputReady) finish(target);
                        else if ((reason == 4 || error < 0) && target.outputReady) fail(target, "media", error);
                    });
                }
                @Override public void commandReply(long requestId, int error) {
                    if (!stopFence.isActive() || stoppingPlayer != active) return;
                    if (stopFence.onCommandReply(requestId, error) && stopFence.failed())
                        finishStopBoundary(false);
                }
                @Override public void eventsDrained() {
                    if (stopFence.isActive() && stoppingPlayer == active && stopFence.onEventsDrained())
                        finishStopBoundary(true);
                }
                @Override public void eventProperty(String name, boolean value) {
                    post(target -> {
                        if ("core-idle".equals(name)) {
                            target.output.coreIdle = value;
                            updateDiagnostic(target, null);
                            if (!target.inPlaceReplacement) {
                                JSONObject detail = new JSONObject();
                                try { detail.put("core_idle", value); } catch (Exception ignored) {}
                                send(target.id, "outputstate", detail);
                            }
                            return;
                        }
                        if ("vo-configured".equals(name)) {
                            // This property has no source entry id and can be
                            // a late value from the retired source. The
                            // accepted replacement reads the current value in
                            // rendered(), after its PLAYBACK_RESTART fence.
                            if (!target.inPlaceReplacement) {
                                target.output.configured = value;
                                rendered(target);
                            }
                            return;
                        }
                        if (target.inPlaceReplacement) return;
                        if ("eof-reached".equals(name) && value && target.outputReady) finish(target);
                        else if ("paused-for-cache".equals(name) && target.outputReady && target.wantsPlay && !background)
                            MpvPlayerBridge.this.event(target, value ? "buffering" : "playing", null);
                        else if ("pause".equals(name) && target.outputReady && !background)
                            MpvPlayerBridge.this.event(target, value ? "paused" : "playing", null);
                    });
                }
                @Override public void event(int value) {
                    post(target -> {
                        if (value == MPVLib.MpvEvent.MPV_EVENT_FILE_LOADED) {
                            if (!target.sourceSwitch.onFileLoaded()) return;
                            target.output.loaded = true;
                            target.fileLoadedAt = SystemClock.uptimeMillis();
                            maybeApplyPortraitAspect(target);
                            String loadedProfile = currentDecodeProfile(target);
                            if (target.mode == MpvDecodeMode.AUTOMATIC && !target.softwareFallback
                                    && isHardwareDecoder(active)
                                    && MpvPortraitAspectPolicy.useCachedDecodeFailure(decodeMemory.isBroken(loadedProfile),
                                        !target.portraitAspectOverride.isEmpty())) {
                                retrySoftware(target, "known_broken_profile", false);
                                return;
                            }
                            if (target.pendingSeek) {
                                active.command(new String[]{"seek", Double.toString(target.position / 1000.0), "absolute+exact"});
                                target.pendingSeek = false;
                            }
                            if (target.inPlaceReplacement) {
                                if (target.wantsPlay) applyPlayState(target);
                                else {
                                    // Decode one muted frame so a paused target
                                    // has a presentable surface before its cover
                                    // is released.
                                    target.pauseAfterFirstFrame = true;
                                    active.setPropertyBoolean("pause", false);
                                }
                                updateDiagnostic(target, null);
                                return;
                            }
                            applyPlayState(target);
                            updateDiagnostic(target, null);
                        } else if (value == MPVLib.MpvEvent.MPV_EVENT_PLAYBACK_RESTART) {
                            if (!target.sourceSwitch.onPlaybackRestart()) return;
                            if (target.inPlaceReplacement) acceptInPlacePlaybackRestart(target);
                            else { target.output.restarted = true; rendered(target); }
                        }
                    });
                }
            });
            active.init();
            active.observeProperty("eof-reached", MPVLib.MpvFormat.MPV_FORMAT_FLAG);
            active.observeProperty("pause", MPVLib.MpvFormat.MPV_FORMAT_FLAG);
            active.observeProperty("paused-for-cache", MPVLib.MpvFormat.MPV_FORMAT_FLAG);
            active.observeProperty("vo-configured", MPVLib.MpvFormat.MPV_FORMAT_FLAG);
            active.observeProperty("core-idle", MPVLib.MpvFormat.MPV_FORMAT_FLAG);
            return active;
        } catch (LinkageError | RuntimeException failure) {
            player = null;
            try { active.destroy(); } catch (RuntimeException ignored) {}
            return null;
        }
    }
    private static void option(MPVLib player, String name, String value) {
        if (player.setOptionString(name, value) < 0) throw new IllegalStateException("MPV option rejected: " + name);
    }
    private static boolean finite(double value) { return !Double.isNaN(value) && !Double.isInfinite(value); }
    private void applyPlayState(Session target) {
        if (!current(target) || target.player == null) return;
        target.player.setPropertyBoolean("pause", background || !target.wantsPlay);
    }
    private void acceptInPlacePlaybackRestart(Session target) {
        target.inPlaceReplacement = false;
        target.output.restarted = true;
        rendered(target);
        if (target.pauseAfterFirstFrame && target.player != null) {
            target.pauseAfterFirstFrame = false;
            target.player.setPropertyBoolean("pause", true);
        }
    }
    private void guarded(Session target, Runnable action) {
        if (!current(target)) return;
        try { action.run(); } catch (RuntimeException failure) { fail(target, "player"); }
    }
    private void armTimeout(Session target) {
        if (target.timeout != null) handler.removeCallbacks(target.timeout);
        if (background || target.outputReady) return;
        target.timeout = () -> { if (current(target) && !target.outputReady && !background) fail(target, "output_timeout"); };
        handler.postDelayed(target.timeout, target.experimentalHardwareReplace ? 6000 : 25000);
    }
    private void rendered(Session target) {
        if (!current(target) || target.player == null) return;
        MPVLib player = target.player;
        Integer w = player.getPropertyInt("dwidth"), h = player.getPropertyInt("dheight");
        target.output.width = w == null ? 0 : w; target.output.height = h == null ? 0 : h;
        target.output.vo = property(player, "current-vo");
        target.output.configured = Boolean.TRUE.equals(player.getPropertyBoolean("vo-configured"));
        Boolean coreIdle = player.getPropertyBoolean("core-idle");
        if (coreIdle != null) target.output.coreIdle = coreIdle;
        if (target.inPlaceReplacement || !target.output.ready(surface.getHolder().getSurface().isValid())) return;
        maybeApplyPortraitAspect(target);
        if (target.mode == MpvDecodeMode.AUTOMATIC && !target.softwareFallback
                && isHardwareDecoder(player)
                && MpvPortraitAspectPolicy.useCachedDecodeFailure(decodeMemory.isBroken(currentDecodeProfile(target)),
                    !target.portraitAspectOverride.isEmpty())) {
            retrySoftware(target, "known_broken_profile", false);
            return;
        }
        String decoder = player.getPropertyString("video-codec");
        target.decoder = decoder == null ? "" : decoder;
        if (!target.outputReady) {
            target.outputReady = true;
            target.outputReadyAt = SystemClock.uptimeMillis();
            updateSoftwareSpeedFrameDrop(target, property(player, "hwdec-current"));
            if(target.experimentalHardwareReplace)android.util.Log.i("HongguoTV-MPV","Hardware in-place output ready ms="+(target.outputReadyAt-target.loadRequestedAt));
            handler.removeCallbacks(target.timeout);
            JSONObject detail = new JSONObject();
            try { detail.put("width", target.output.width).put("height", target.output.height)
                .put("core_idle", target.output.coreIdle); } catch (Exception ignored) {}
            // The shared adapter's frame event means presentation-ready here.
            // libmpv has no physical first-frame callback; report that honestly.
            event(target, "frame", detail);
            armGreenFrameProbe(target);
            armStartupProgress(target);
        }
        refreshInPlaceReplaceAvailability();
        if (!background) event(target, target.wantsPlay ? "playing" : "paused", null);
    }
    private void finish(Session target) {
        if (!current(target) || target.completedEof) return;
        cancelStartupProgress(target);
        greenFrameProbe.cancel();
        reportProgress(target);
        target.completedEof = true;
        event(target, "ended", null); target.terminal = true;
        try { target.player.setPropertyBoolean("pause", true); } catch (RuntimeException ignored) {}
        handler.removeCallbacks(target.timeout);
        refreshInPlaceReplaceAvailability();
    }
    void setDecoderLabHwdec(String requested) {
        if (!BuildConfig.DEBUG || !web.getContext().getPackageName().endsWith(".decoderlab.debug")
                || player != null || session != null) throw new IllegalStateException("decoder lab only before source");
        if (!"mediacodec".equals(requested) && !"mediacodec-copy".equals(requested))
            throw new IllegalArgumentException("invalid decoder lab path");
        decoderLabHwdec = requested;
    }
    private String requestedHwdec(MpvDecodeMode mode, boolean softwareFallback) {
        // Preserve production recovery, and independently report the actual decoder;
        // a fallback cannot count as a successfully tested requested hardware mode.
        if (mode == MpvDecodeMode.AUTOMATIC && !softwareFallback && !decoderLabHwdec.isEmpty())
            return decoderLabHwdec;
        return MpvPortraitAspectPolicy.hwdec(android.os.Build.MODEL, mode, softwareFallback);
    }
    private String activeHwdec(Session target) {
        return requestedHwdec(target.mode, target.softwareFallback);
    }
    private void maybeApplyPortraitAspect(Session target) {
        if (!current(target) || target.player == null || !target.output.loaded
                || !MpvPortraitAspectPolicy.eligible(target.mode, target.softwareFallback)) return;
        if (!target.portraitAspectOverride.isEmpty()) {
            // These are logical display dimensions after a successful ratio
            // override, not a claim that the decoder recovered missing pixels.
            target.output.width = target.portraitAspectWidth;
            target.output.height = target.portraitAspectHeight;
            return;
        }
        if (target.portraitAspectChecks >= MpvPortraitAspectPolicy.MAX_CHECKS) return;
        target.portraitAspectChecks++;
        try {
            MPVLib active = target.player;
            int w = positive(active.getPropertyInt("video-dec-params/w"));
            int h = positive(active.getPropertyInt("video-dec-params/h"));
            if (!MpvPortraitAspectPolicy.clamped(w, h)) return;
            int sw = positive(active.getPropertyInt("current-tracks/video/demux-w"));
            int sh = positive(active.getPropertyInt("current-tracks/video/demux-h"));
            Integer rotation = active.getPropertyInt("current-tracks/video/demux-rotation");
            String codec = property(active, "current-tracks/video/codec");
            if (codec.isEmpty()) codec = property(active, "video-format");
            String aspect = MpvPortraitAspectPolicy.override(property(active, "hwdec-current"), codec,
                w, h, sw, sh, rotation == null ? 0 : rotation,
                active.getPropertyDouble("current-tracks/video/demux-par"));
            if (aspect.isEmpty()) return;
            active.setPropertyString("video-aspect-override", aspect);
            target.portraitAspectOverride = aspect;
            target.portraitAspectWidth = sw;
            target.portraitAspectHeight = sh;
            target.output.width = sw;
            target.output.height = sh;
        } catch (RuntimeException ignored) {
            // An optional display repair must not fail a playable source.
        }
    }
    private static int positive(Integer value) { return value == null || value <= 0 ? 0 : value; }
    private static boolean isHardwareDecoder(MPVLib active) {
        if (active == null) return false;
        try {
            String current = active.getPropertyString("hwdec-current");
            return current != null && current.trim().toLowerCase(java.util.Locale.ROOT).startsWith("mediacodec");
        } catch (RuntimeException ignored) { return false; }
    }
    private String currentDecodeProfile(Session target) {
        if (target.player == null) return "";
        try {
            target.decoder = property(target.player, "video-codec");
            target.pixelFormat = property(target.player, "video-params/pixelformat");
            Integer w = target.player.getPropertyInt("width"), h = target.player.getPropertyInt("height");
            if (w == null || h == null || w < 1 || h < 1) {
                w = target.player.getPropertyInt("dwidth");
                h = target.player.getPropertyInt("dheight");
            }
            return MpvDecodeMemory.profile(target.decoder, target.pixelFormat,
                w == null ? 0 : w, h == null ? 0 : h);
        } catch (RuntimeException ignored) { return ""; }
    }
    private void armGreenFrameProbe(Session target) {
        if (target.mode != MpvDecodeMode.AUTOMATIC || target.softwareFallback
                || !isHardwareDecoder(target.player)) {
            greenFrameProbe.cancel();
            return;
        }
        greenFrameProbe.start(surface,
            () -> current(target) && target.outputReady && !background
                && target.mode == MpvDecodeMode.AUTOMATIC && !target.softwareFallback
                && isHardwareDecoder(target.player),
            (success, green, probeNumber) -> {
                if (!current(target)) return;
                target.greenProbes = probeNumber;
                target.greenStreak = MpvGreenFramePolicy.nextStreak(target.greenStreak, success && green);
                updateDiagnostic(target, null);
                if (MpvGreenFramePolicy.shouldFallback(target.greenStreak))
                    retrySoftware(target, "green_frame", true);
            });
    }
    private void retrySoftware(Session target, String reason, boolean rememberProfile) {
        if (!current(target) || !MpvFallbackPolicy.canRetryInSoftware(target.mode,
                target.softwareFallback, isHardwareDecoder(target.player), reason)) return;
        if(target.experimentalHardwareReplace)hardwareInPlaceDisabled=true;
        if (rememberProfile) {
            String profile = currentDecodeProfile(target);
            if (decodeMemory.learn(profile))
                preferences.edit().putString(MpvDecodeMemory.STORAGE_KEY, decodeMemory.store()).apply();
        }
        Double position = target.player.getPropertyDouble("time-pos");
        if (position != null && finite(position)) target.position = Math.max(0, Math.round(position * 1000));
        JSONObject payload;
        try {
            payload = new JSONObject(target.data.toString());
            payload.put("start_position", target.position / 1000.0);
            payload.put("paused", !target.wantsPlay);
        } catch (Exception ignored) { return; }
        JSONObject detail = new JSONObject();
        try { detail.put("reason", reason); } catch (Exception ignored) {}
        event(target, "buffering", detail);
        requestStop(target.id, target.source, payload, true, reason);
    }
    private void updateSoftwareSpeedFrameDrop(Session target, String actualDecoder) {
        if (target.player == null || !target.outputReady) return;
        // At ordinary speeds and with hardware decode, retain the pinned libmpv
        // default. A reused client is reset to the default before every loadfile.
        Double actualSpeed = speed > 1.0 && "no".equals(actualDecoder)
            ? target.player.getPropertyDouble("speed") : null;
        boolean enabled = MpvSoftwareSpeedFrameDropPolicy.enabled(target.outputReady, actualDecoder, actualSpeed);
        if (enabled == target.softwareSpeedFrameDrop || (enabled && target.softwareSpeedFrameDropRejected)) return;
        try {
            target.player.setPropertyString("framedrop", MpvSoftwareSpeedFrameDropPolicy.option(enabled));
            target.softwareSpeedFrameDrop = enabled;
        } catch (RuntimeException rejected) {
            // Do not turn a rejected optional acceleration setting into a player error.
            target.softwareSpeedFrameDropRejected = enabled;
            android.util.Log.w("HongguoTV-MPV", "Software speed frame-drop option rejected", rejected);
        }
    }
    private void checkDecodeStall(Session target) {
        long now = SystemClock.uptimeMillis();
        String actualDecoder = property(target.player, "hwdec-current");
        updateSoftwareSpeedFrameDrop(target, actualDecoder);
        boolean hardware = actualDecoder.trim().toLowerCase(java.util.Locale.ROOT).startsWith("mediacodec");
        boolean eligible = MpvDecodeStallPolicy.shouldSample(target.outputReady, background,
            !target.wantsPlay, target.terminal, target.mode == MpvDecodeMode.AUTOMATIC,
            hardware && !target.softwareFallback, speed > 1.0);
        if (!eligible) {
            target.dropSampleAt = 0;
            target.dropBase = 0;
            target.stallStrikes = 0;
            return;
        }
        if (target.dropSampleAt > 0 && now - target.dropSampleAt < MpvDecodeStallPolicy.WINDOW_MS) return;
        Integer currentDrops = target.player.getPropertyInt("decoder-frame-drop-count");
        if (currentDrops == null || currentDrops < 0) return;
        if (target.dropSampleAt == 0 || currentDrops < target.dropBase) {
            target.dropSampleAt = now;
            target.dropBase = currentDrops;
            target.stallStrikes = 0;
            return;
        }
        long elapsed = now - target.dropSampleAt;
        if (elapsed < MpvDecodeStallPolicy.WINDOW_MS) return;
        long dropped = currentDrops - target.dropBase;
        target.stallStrikes = MpvDecodeStallPolicy.heavy(dropped, elapsed) ? target.stallStrikes + 1 : 0;
        target.dropSampleAt = now;
        target.dropBase = currentDrops;
        updateDiagnostic(target, null);
        if (MpvDecodeStallPolicy.shouldFallback(target.mode, target.softwareFallback, hardware, target.stallStrikes))
            retrySoftware(target, "decode_stall", false);
    }
    private void fail(Session target, String kind) {
        fail(target, kind, 0);
    }
    private void fail(Session target, String kind, int code) {
        if (!current(target)) return;
        // A failed optimistic hardware transition first returns to the known
        // stop-fenced hardware path, not a permanent software downgrade.
        if(target.experimentalHardwareReplace&&!target.outputReady){
            hardwareInPlaceDisabled=true;
            try{
                JSONObject payload=new JSONObject(target.data.toString());
                payload.put("start_position",target.position/1000.0).put("paused",!target.wantsPlay)
                    .put("prepared_episode",false);
                android.util.Log.i("HongguoTV-MPV","Hardware transition fallback: "+kind);
                requestStop(target.id,target.source,payload,false,"hardware_replace_retry");
                return;
            }catch(Exception ignored){}
        }
        if (MpvFallbackPolicy.canRetryInSoftware(target.mode, target.softwareFallback,
                isHardwareDecoder(target.player), kind, target.output.videoDecodeError())) {
            retrySoftware(target, kind, false);
            return;
        }
        JSONObject detail = new JSONObject();
        target.errorKind = kind; target.errorCode = code;
        try { detail.put("kind", kind).put("code", code); } catch (Exception ignored) {}
        event(target, "error", detail); target.terminal = true;
        dispose(target); holder.setVisibility(View.VISIBLE); holder.setAlpha(0f);
    }
    private void cancelStartupProgress(Session target) {
        if (target == null || target.startupProgress == null) return;
        handler.removeCallbacks(target.startupProgress);
        target.startupProgress = null;
    }
    private void armStartupProgress(Session target) {
        cancelStartupProgress(target);
        final MPVLib active = target.player;
        final long epoch = target.surfaceEpoch;
        final MpvStartupProgress probe = new MpvStartupProgress(SystemClock.uptimeMillis(), target.position);
        target.startupProgress = new Runnable() {
            @Override public void run() {
                if (target.startupProgress != this) return;
                boolean eligible = current(target) && target.player == active && active != null
                    && target.outputReady && !target.inPlaceReplacement && target.wantsPlay && !background
                    && target.surfaceEpoch == epoch && surfaceEpoch == epoch && playerSurfaceAttached
                    && surfaceAvailable();
                if (!probe.maySample(SystemClock.uptimeMillis(), eligible)) {
                    cancelStartupProgress(target);
                    return;
                }
                guarded(target, () -> {
                    // Only read the clock/idle flag in this bounded window;
                    // keep the full diagnostics and steady progress at 500ms.
                    Double position = active.getPropertyDouble("time-pos");
                    boolean running = Boolean.FALSE.equals(active.getPropertyBoolean("core-idle"));
                    if (probe.advanced(position, running)) {
                        cancelStartupProgress(target);
                        target.output.coreIdle = false;
                        JSONObject detail = new JSONObject();
                        try { detail.put("core_idle", false); } catch (Exception ignored) {}
                        send(target.id, "outputstate", detail);
                        reportProgress(target);
                    } else handler.postDelayed(this, MpvStartupProgress.RETRY_MS);
                });
            }
        };
        handler.post(target.startupProgress);
    }
    private final Runnable progress = new Runnable() {
        @Override public void run() {
            if (destroyed) return;
            Session target = session;
            if (target != null && current(target) && target.player != null) guarded(target, () -> {
                if (!target.outputReady) rendered(target);
                if (target.outputReady) {
                    maybeApplyPortraitAspect(target);
                    reportProgress(target);
                    checkDecodeStall(target);
                }
                else updateDiagnostic(target, null);
            });
            handler.postDelayed(this, 500);
        }
    };
    private void reportProgress(Session target) {
        if (target.player == null) return;
        Double position = target.player.getPropertyDouble("time-pos"), duration = target.player.getPropertyDouble("duration");
        if (position != null && finite(position)) target.position = Math.max(0, Math.round(position * 1000));
        if (duration != null && finite(duration)) target.duration = Math.max(0, Math.round(duration * 1000));
        updateDiagnostic(target, null);
        web.evaluateJavascript("window.HongguoNativePlayback&&window.HongguoNativePlayback.progress(" + JSONObject.quote(target.id) + "," + target.position + "," + target.duration + ")", null);
    }
    private void updateDiagnostic(Session target, JSONObject detail) {
        try {
            JSONObject fields = new JSONObject().put("engine", "mpv").put("state", target.state)
                .put("diagnostic_id", target.diagnosticId)
                .put("surface", "SurfaceView").put("mode", target.mode.id).put("hwdec_requested", target.mode.hwdec).put("output_ready", target.outputReady)
                .put("hwdec_active_request", activeHwdec(target))
                .put("software_fallback", target.softwareFallback)
                .put("fallback_reason", target.fallbackReason)
                .put("experimental_hardware_replace",target.experimentalHardwareReplace)
                .put("hardware_replace_disabled",hardwareInPlaceDisabled)
                .put("portrait_aspect_override", target.portraitAspectOverride)
                .put("green_frame_probe_count", target.greenProbes)
                .put("green_frame_streak", target.greenStreak)
                .put("decode_stall_strikes", target.stallStrikes)
                .put("frame_signal", "playback-restart").put("video_decoder", target.decoder)
                .put("width", target.output.width).put("height", target.output.height).put("speed", speed)
                .put("restart_seen", target.output.restarted).put("vo_configured", target.output.configured)
                .put("core_idle", target.output.coreIdle)
                .put("video_output", target.output.vo).put("surface_width", target.output.surfaceWidth)
                .put("surface_height", target.output.surfaceHeight)
                .put("surface_attached", target.output.attached && surface.getHolder().getSurface().isValid())
                .put("surface_visible", holder.getVisibility() == View.VISIBLE && surface.isShown())
                .put("output_messages", target.output.messages())
                .put("open_requested", target.output.openRequested)
                .put("file_loaded", target.output.loaded)
                .put("last_stop_fence_ms", lastStopFenceMs)
                .put("end_file_seen", target.output.endFileSeen);
            if (target.loadRequestedAt > 0) {
                fields.put("load_to_file_loaded_ms", target.fileLoadedAt > 0 ? target.fileLoadedAt - target.loadRequestedAt : -1)
                    .put("load_to_output_ready_ms", target.outputReadyAt > 0 ? target.outputReadyAt - target.loadRequestedAt : -1);
            }
            if (target.output.endFileSeen) {
                fields.put("end_file_reason", target.output.endFileReason)
                    .put("end_file_error", target.output.endFileError);
            }
            if (target.player != null) {
                MPVLib player = target.player;
                target.decoder = property(player, "video-codec");
                fields.put("video_decoder", target.decoder).put("hwdec_current", property(player, "hwdec-current"));
                fields.put("decode_pixel_format", property(player, "video-dec-params/pixelformat"))
                    .put("output_pixel_format", property(player, "video-params/pixelformat"));
                fields.put("gpu_scale",property(player,"scale")).put("gpu_dscale",property(player,"dscale"))
                    .put("video_colormatrix",property(player,"video-params/colormatrix"))
                    .put("video_colorlevels",property(player,"video-params/colorlevels"))
                    .put("video_primaries",property(player,"video-params/primaries"))
                    .put("video_gamma",property(player,"video-params/gamma"));
                Double fps = player.getPropertyDouble("container-fps");
                if (fps != null && finite(fps) && fps > 0) fields.put("source_fps", fps);
                Integer codedWidth = player.getPropertyInt("video-dec-params/w"), codedHeight = player.getPropertyInt("video-dec-params/h");
                if (codedWidth != null && codedWidth > 0) fields.put("coded_width", codedWidth);
                if (codedHeight != null && codedHeight > 0) fields.put("coded_height", codedHeight);
                Integer decodedDrops = player.getPropertyInt("decoder-frame-drop-count"), outputDrops = player.getPropertyInt("frame-drop-count");
                Double avsync = player.getPropertyDouble("avsync");
                Double cacheDuration = player.getPropertyDouble("demuxer-cache-duration");
                if (decodedDrops != null && decodedDrops >= 0) fields.put("decoder_frame_drop_count", decodedDrops);
                if (outputDrops != null && outputDrops >= 0) fields.put("frame_drop_count", outputDrops);
                Integer mistimed = player.getPropertyInt("mistimed-frame-count");
                Integer delayed = player.getPropertyInt("vo-delayed-frame-count");
                if (mistimed != null && mistimed >= 0) fields.put("mistimed_frame_count", mistimed);
                if (delayed != null && delayed >= 0) fields.put("vo_delayed_frame_count", delayed);
                if (avsync != null && finite(avsync)) fields.put("avsync", avsync);
                if (cacheDuration != null && finite(cacheDuration) && cacheDuration >= 0)
                    fields.put("demuxer_cache_duration", cacheDuration);
                putMediaCodecLayout(fields, player.getMediaCodecLayout(), player.getMediaCodecDecoderName());
                fields.put("audio_output", property(player, "current-ao"))
                    .put("audio_codec", property(player, "audio-codec"))
                    .put("audio_format", property(player, "audio-out-params/format"));
                Integer rate = player.getPropertyInt("audio-out-params/samplerate");
                Integer channels = player.getPropertyInt("audio-out-params/channel-count");
                if (rate != null) fields.put("audio_rate", rate);
                if (channels != null) fields.put("audio_channels", channels);
                Double audioDelay = player.getPropertyDouble("audio-delay");
                if (audioDelay != null && finite(audioDelay)) fields.put("audio_delay_ms", Math.round(audioDelay * 1000));
                Boolean actualMute = player.getPropertyBoolean("mute"), actualPause = player.getPropertyBoolean("pause");
                Double actualVolume = player.getPropertyDouble("volume");
                if (actualMute != null) fields.put("actual_mute", actualMute);
                if (actualPause != null) fields.put("actual_pause", actualPause);
                if (actualVolume != null && finite(actualVolume)) fields.put("actual_volume", actualVolume);
            }
            if (!target.errorKind.isEmpty()) fields.put("error_kind", target.errorKind).put("error_code", target.errorCode);
            diagnostic = fields.toString();
        } catch (Exception ignored) {}
    }
    private static String property(MPVLib player, String name) {
        String value = player.getPropertyString(name);
        // Only codec/output properties are queried. Bound strings before crossing the bridge.
        return value == null ? "" : value.substring(0, Math.min(value.length(), 80));
    }
    private static void putMediaCodecLayout(JSONObject fields, long[] values, String decoderName) throws Exception {
        if (values == null || values.length != 30) return;
        long flags = values[0];
        fields.put("mediacodec_format_seen", (flags & 1) != 0)
            .put("mediacodec_width_reported", (flags & 2) != 0)
            .put("mediacodec_height_reported", (flags & 4) != 0)
            .put("mediacodec_stride_reported", (flags & 8) != 0)
            .put("mediacodec_slice_height_reported", (flags & 16) != 0)
            .put("mediacodec_color_format_reported", (flags & 32) != 0)
            .put("mediacodec_crop_available", (flags & 64) != 0)
            .put("mediacodec_decoder_known", (flags & 128) != 0)
            .put("mediacodec_stride_fallback_available", (flags & 256) != 0)
            .put("mediacodec_slice_height_fallback_available", (flags & 512) != 0)
            .put("mediacodec_stride_overridden", (flags & 1024) != 0)
            .put("mediacodec_slice_height_overridden", (flags & 2048) != 0)
            .put("mediacodec_copy_layout_available", (flags & 4096) != 0)
            .put("mediacodec_capture_active", (flags & 8192) != 0)
            .put("mediacodec_capture_incomplete", (flags & 16384) != 0)
            .put("mediacodec_capture_requested", (flags & 32768) != 0)
            .put("mediacodec_decoder_family", values[6]);
        if (decoderName != null && decoderName.matches("[A-Za-z0-9._-]{1,96}"))
            fields.put("mediacodec_decoder", decoderName);
        if ((flags & 2) != 0) fields.put("mediacodec_width", values[1]);
        if ((flags & 4) != 0) fields.put("mediacodec_height", values[2]);
        if ((flags & 8) != 0) fields.put("mediacodec_stride", values[3]);
        if ((flags & 16) != 0) fields.put("mediacodec_slice_height", values[4]);
        if ((flags & 32) != 0) fields.put("mediacodec_color_format", values[5]);
        if ((flags & 64) != 0) {
            fields.put("mediacodec_crop_top", values[7]).put("mediacodec_crop_bottom", values[8])
                .put("mediacodec_crop_left", values[9]).put("mediacodec_crop_right", values[10])
                .put("mediacodec_display_width", values[11]).put("mediacodec_display_height", values[12]);
        }
        if ((flags & 256) != 0) fields.put("mediacodec_stride_ffmpeg_fallback", values[13]);
        if ((flags & 512) != 0) fields.put("mediacodec_slice_height_ffmpeg_fallback", values[14]);
        if ((flags & 4096) != 0) {
            fields.put("mediacodec_copy_width", values[15]).put("mediacodec_copy_height", values[16])
                .put("mediacodec_copy_stride", values[17]).put("mediacodec_copy_slice_height", values[18])
                .put("mediacodec_copy_crop_top", values[19]).put("mediacodec_copy_crop_bottom", values[20])
                .put("mediacodec_copy_crop_left", values[21]).put("mediacodec_copy_crop_right", values[22])
                .put("mediacodec_copy_line_y", values[23]).put("mediacodec_copy_line_u", values[24])
                .put("mediacodec_copy_line_v", values[25]);
        }
        String[] cropEdges = {"top", "bottom", "left", "right"};
        for (int i = 0; i < cropEdges.length; ++i) {
            boolean reported = (flags & (65536L << i)) != 0;
            fields.put("mediacodec_crop_" + cropEdges[i] + "_reported", reported);
            if (reported) fields.put("mediacodec_reported_crop_" + cropEdges[i], values[26 + i]);
        }
    }
    private void event(Session target, String name, JSONObject detail) {
        if (!current(target)) return;
        target.state = name; updateDiagnostic(target, detail); send(target.id, name, detail);
    }
    private void send(String id, String name, JSONObject detail) {
        if (!destroyed) web.evaluateJavascript("window.HongguoNativePlayback&&window.HongguoNativePlayback.event(" + JSONObject.quote(id) + "," + JSONObject.quote(name) + "," + (detail == null ? "{}" : detail.toString()) + ")", null);
    }
    @JavascriptInterface public void begin(String id) {
        // WebView calls begin() before a new source is played. Keep the active
        // session and its play intent so software decode can replace in place;
        // an existing stop fence owns the transition already.
        handler.post(() -> {
            if (destroyed || stopFence.isActive()) return;
            Session active = session;
            if (active != null && current(active) && active.player != null) {
                cancelStartupProgress(active);
                guarded(active, () -> active.player.setPropertyBoolean("pause", true));
            }
        });
    }
    @JavascriptInterface public void stop() { handler.post(() -> { requestStop(null, null, null); holder.setVisibility(View.VISIBLE); holder.setAlpha(0f); }); }
    @JavascriptInterface public void pause() { handler.post(() -> {
        if (stopFence.isActive()) { transition.setPlayIntent(false); return; }
        Session s = session; if (s != null) guarded(s, () -> { cancelStartupProgress(s); s.wantsPlay = false; if (s.player != null) s.player.setPropertyBoolean("pause", true); });
    }); }
    @JavascriptInterface public void resume() { handler.post(() -> {
        if (stopFence.isActive()) { transition.setPlayIntent(true); return; }
        Session s = session; if (s != null) guarded(s, () -> { s.wantsPlay = true; if (s.player != null && s.output.loaded && s.output.attached && !background) s.player.setPropertyBoolean("pause", false); });
    }); }
    @JavascriptInterface public void setSpeed(double value) {
        if (!finite(value) || value <= 0 || value > 4) return;
        handler.post(() -> { speed = value; Session s = session; if (s != null) guarded(s, () -> { if (s.player != null) { s.player.setPropertyDouble("speed", value); if (s.outputReady) updateSoftwareSpeedFrameDrop(s, property(s.player, "hwdec-current")); } }); });
    }
    @JavascriptInterface public void setVolume(double value, boolean silent) {
        if (!finite(value)) return;
        handler.post(() -> { volume = Math.max(0, Math.min(1, value)); muted = silent;
            Session s = session; if (s != null) guarded(s, () -> { if (s.player != null) { s.player.setPropertyDouble("volume", volume * 100); s.player.setPropertyBoolean("mute", muted); } });
        });
    }
    @JavascriptInterface public void seekTo(double seconds) {
        if (!finite(seconds) || seconds < 0) return;
        handler.post(() -> { Session s = session; if (s != null) guarded(s, () -> {
            cancelStartupProgress(s);
            s.position = Math.round(seconds * 1000);
            s.pendingSeek = !s.output.loaded;
            // User initiated seeks should land on a nearby keyframe first.
            // Initial resume/episode positions keep absolute+exact in the
            // FILE_LOADED path, where timestamp fidelity matters more than
            // interactive latency on a network source.
            if (s.output.loaded && s.player != null) s.player.command(new String[]{"seek", Double.toString(seconds), "absolute"});
        }); });
    }
    @JavascriptInterface public void seekBy(int seconds) { handler.post(() -> { if (session != null) seekTo(Math.max(0, session.position / 1000.0 + Math.max(-60, Math.min(60, seconds)))); }); }
    @JavascriptInterface public void bounds(float l, float t, float w, float h) {
        if (!PlaybackBounds.valid(l, t, w, h)) return;
        handler.post(() -> {
            left = l; top = t; width = w; height = h;
            // Do not resize the holder while an old source is fenced. A
            // LayoutParams change can destroy/recreate the SurfaceView, and
            // that is the exact window in which the next source is being
            // attached. installSession() applies the latest cached bounds
            // once the fence has completed and before attachSurface().
            applyBoundsWhenIdle();
        });
    }
    private void applyBoundsWhenIdle() {
        if (!stopFence.isActive()) applyBounds();
    }
    private boolean applyBounds() {
        if (!PlaybackBounds.valid(left, top, width, height)) return false;
        int w = Math.round(web.getWidth() * width), h = Math.round(web.getHeight() * height);
        if (!PlaybackBounds.visible(w, h)) return false;
        FrameLayout.LayoutParams current = (FrameLayout.LayoutParams) holder.getLayoutParams();
        int l = Math.round(web.getWidth() * left), t = Math.round(web.getHeight() * top);
        if (current != null && current.width == w && current.height == h
                && current.leftMargin == l && current.topMargin == t) {
            return true;
        }
        FrameLayout.LayoutParams layout = new FrameLayout.LayoutParams(w, h);
        layout.leftMargin = l; layout.topMargin = t;
        holder.setLayoutParams(layout);
        return true;
    }
    @Override public void surfaceCreated(SurfaceHolder surfaceHolder) {
        surfaceReady = true;
        if (installPendingSessionIfReady()) return;
        Session target = session;
        if (target == null || !current(target)) return;
        armTimeout(target);
        start(target);
    }
    private void surfaceSize(Session target, int w, int h) {
        target.output.surfaceWidth = w; target.output.surfaceHeight = h;
        if (target.player != null && target.output.attached && w > 0 && h > 0)
            target.player.setPropertyString("android-surface-size", w + "x" + h);
    }
    @Override public void surfaceChanged(SurfaceHolder surfaceHolder, int format, int w, int h) {
        surfaceReady = true;
        if (installPendingSessionIfReady()) return;
        Session target = session;
        if (target != null) guarded(target, () -> { surfaceSize(target, w, h); rendered(target); });
    }
    @Override public void surfaceDestroyed(SurfaceHolder surfaceHolder) {
        greenFrameProbe.cancel();
        surfaceReady = false;
        surfaceEpoch++;
        Session s = session;
        boolean sessionOwnsPlayer = s != null && s.player != null;
        boolean currentSession = current(s);
        MpvSurfaceLifecyclePolicy.Action action = MpvSurfaceLifecyclePolicy.onDestroyed(
            stopFence.isActive(), sessionOwnsPlayer, currentSession, player != null);
        if (action == MpvSurfaceLifecyclePolicy.Action.DEFER_STOPPING_SESSION) {
            // Let the stop reply and queued END_FILE/events settle before
            // destroying libmpv. finishStopBoundary() will retire it after
            // the fence if this Surface generation is no longer reusable.
            return;
        }
        if (action == MpvSurfaceLifecyclePolicy.Action.RECREATE_ACTIVE_SESSION) suspendForSurfaceRecreation(s);
        else if (action == MpvSurfaceLifecyclePolicy.Action.RETIRE_ORPHAN) {
            MPVLib stale = s != null && s.player != null ? s.player : player;
            if (s != null && s.player == stale) {
                s.player = null;
                s.output.attached = false;
                s.output.loaded = false;
                s.outputReady = false;
                if (session == s && !current(s)) session = null;
            }
            retire(stale);
        }
    }
    private void suspendForSurfaceRecreation(Session target) {
        guarded(target, () -> {
            if (target.player == null) return;
            Double position = target.player.getPropertyDouble("time-pos");
            if (position != null && finite(position)) target.position = Math.max(0, Math.round(position * 1000));
            if (target.outputReady) reportProgress(target);
            // Reuse the existing Surface destruction recovery: retire the
            // client and keep this exact source/position for a fresh client.
            dispose(target); target.output.loaded = false; target.outputReady = false;
            target.output.restarted = false; target.output.configured = false; target.output.vo = "";
            target.output.surfaceWidth = 0; target.output.surfaceHeight = 0;
            event(target, "buffering", null);
        });
    }
    private void dispose(Session target) {
        cancelStartupProgress(target);
        if (session == target) greenFrameProbe.cancel();
        if (target.timeout != null) handler.removeCallbacks(target.timeout);
        target.inPlaceReplacement = false;
        target.sourceSwitch.clear();
        inPlaceReplaceAvailable = false;
        MPVLib old = target.player; target.player = null;
        if (old != null) {
            try {
                old.setPropertyBoolean("mute", true);
            } catch (RuntimeException ignored) {
                // Destroy still owns cleanup if a dying source rejected a command.
            } finally { target.output.attached = false; if (old == player) player = null; playerSurfaceAttached = false; playerQuiescent = true; old.destroy(); }
        }
    }
    private void requestStop(String id, String source, JSONObject data) {
        requestStop(id, source, data, false, "");
    }
    private void requestStop(String id, String source, JSONObject data,
                             boolean softwareFallback, String fallbackReason) {
        inPlaceReplaceAvailable = false;
        greenFrameProbe.cancel();
        if (stopFence.isActive()) {
            if (id == null) { generation++; transition.clear(); }
            else transition.queue(newSession(generation, id, source, data, softwareFallback, fallbackReason));
            return;
        }
        Session old = session; session = null; generation++;
        if (old != null) {
            cancelStartupProgress(old);
            old.terminal = true;
            if (old.timeout != null) handler.removeCallbacks(old.timeout);
            old.player = null;
        }
        if (id == null) transition.clear();
        else transition.queue(newSession(generation, id, source, data, softwareFallback, fallbackReason));
        if (player == null || playerQuiescent) {
            finishStopBoundary(true);
            return;
        }
        stoppingPlayer = player;
        boolean expectEndFile = old != null && old.output.openRequested
            && !old.output.endFileSeen && !"ended".equals(old.state);
        long requestId = ++stopCommandSequence;
        stopSurfaceEpoch = surfaceEpoch;
        stopFenceStartedAt = SystemClock.uptimeMillis();
        stopFence.begin(requestId, expectEndFile);
        stopTimeout = () -> {
            if (stopFence.onTimeout() && stoppingPlayer == player) finishStopBoundary(false);
        };
        handler.postDelayed(stopTimeout, 3000);
        try {
            player.setPropertyBoolean("pause", true);
            player.commandAsync(new String[]{"stop"}, requestId);
        } catch (RuntimeException failure) { finishStopBoundary(false); }
    }
    private void retire(MPVLib stale) {
        if (stale == null) return;
        if (stale == player) { player = null; playerSurfaceAttached = false; playerQuiescent = true; }
        try { stale.destroy(); } catch (RuntimeException ignored) {}
    }
    private void finishStopBoundary(boolean reusable) {
        if (stopTimeout != null) handler.removeCallbacks(stopTimeout);
        stopTimeout = null;
        boolean hadFence = stopFence.isActive();
        if (hadFence && stopFenceStartedAt > 0) {
            lastStopFenceMs = Math.max(0, SystemClock.uptimeMillis() - stopFenceStartedAt);
            stopFenceStartedAt = 0;
        }
        stopFence.clear();
        MPVLib stopped = stoppingPlayer; stoppingPlayer = null;
        boolean sameSurface = !hadFence || stopSurfaceEpoch == surfaceEpoch;
        stopSurfaceEpoch = -1;
        boolean canReuse = !hadFence || MpvSurfaceLifecyclePolicy.canReuseStoppedPlayer(
            reusable, sameSurface, surfaceAvailable());
        if (!canReuse) retire(stopped);
        else playerQuiescent = true;
        installPendingSessionIfReady();
    }
    private Session newSession(long generation, String id, String source, JSONObject data,
                               boolean softwareFallback, String fallbackReason) {
        Session next = new Session(generation, id, source, data, MpvDecodeMode.stored(decoderMode()));
        next.softwareFallback = softwareFallback;
        next.fallbackReason = fallbackReason == null ? "" : fallbackReason;
        return next;
    }
    private boolean installPendingSessionIfReady() {
        if (stopFence.isActive()) return false;
        Session pending = transition.takePendingSessionWhenReady(surfaceAvailable());
        if (pending == null) return false;
        installSession(pending);
        return true;
    }
    private boolean surfaceAvailable() {
        try { return surfaceReady && surface.getHolder().getSurface().isValid(); }
        catch (RuntimeException ignored) { return false; }
    }
    private void refreshInPlaceReplaceAvailability() {
        Session target = session;
        inPlaceReplaceAvailable = target != null && !destroyed && !background
            && mayReplaceInPlace(target, MpvDecodeMode.stored(decoderMode()));
    }
    @Override public void onPause() {
        background = true; inPlaceReplaceAvailable = false; greenFrameProbe.cancel(); Session s = session;
        cancelStartupProgress(s);
        if (s != null) { if (s.timeout != null) handler.removeCallbacks(s.timeout); guarded(s, () -> {
            if (s.player != null) {
                s.player.setPropertyBoolean("pause", true);
                if (s.outputReady) reportProgress(s);
            }
        }); }
    }
    private void cancelStoppedRelease() {
        if (releaseStopped != null) { handler.removeCallbacks(releaseStopped); releaseStopped = null; }
    }
    @Override public void onStop() {
        stopped = true; cancelStoppedRelease();
        final MPVLib captured = player;
        final Session target = session;
        if (captured == null) return;
        releaseStopped = () -> {
            releaseStopped = null;
            if (!PlaybackMemoryPolicy.mayReleaseStopped(stopped && background, destroyed,
                    player == captured && session == target, stopFence.isActive())) return;
            if (target == null && playerQuiescent) retire(captured);
            else if (current(target) && target.player == captured && target.outputReady &&
                    !target.inPlaceReplacement && !target.completedEof) {
                // Usually SurfaceView has already triggered the same teardown.
                // When the Surface survives onStop, release after grace instead.
                suspendForSurfaceRecreation(target);
            }
        };
        handler.postDelayed(releaseStopped, PlaybackMemoryPolicy.BACKGROUND_GRACE_MS);
    }
    @Override public void onTrimMemory(int level) {
        // The fenced stop/Surface lifecycle owns active media teardown. Never
        // destroy a libmpv client held by a pending replacement.
        if (PlaybackMemoryPolicy.trimSpeculation(level) && session == null &&
                playerQuiescent && !stopFence.isActive() && player != null) retire(player);
    }
    @Override public void onResume() {
        stopped = false; cancelStoppedRelease();
        background = false; Session s = session;
        refreshInPlaceReplaceAvailability();
        if (s != null) guarded(s, () -> {
            armTimeout(s); start(s);
            if (s.player != null && s.output.loaded && s.output.attached) s.player.setPropertyBoolean("pause", !s.wantsPlay);
            if (s.outputReady) armGreenFrameProbe(s);
        });
    }
    @Override public void destroy() {
        cancelStoppedRelease(); portraitBackdrop.close();
        destroyed = true; inPlaceReplaceAvailable = false; handler.removeCallbacksAndMessages(null);
        Session active = session; session = null; transition.clear(); generation++;
        if (active != null) {
            active.terminal = true;
            active.sourceSwitch.clear();
            if (active.timeout != null) handler.removeCallbacks(active.timeout);
        }
        stopFence.clear(); stoppingPlayer = null; stopTimeout = null;
        surface.getHolder().removeCallback(this);
        MPVLib old = player; player = null; playerSurfaceAttached = false;
        surfaceReady = false;
        if (old != null) { try { old.destroy(); } catch (RuntimeException ignored) {} }
        holder.setAlpha(0f); holder.setVisibility(View.GONE);
    }
}
