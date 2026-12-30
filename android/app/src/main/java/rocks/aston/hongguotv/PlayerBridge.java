package rocks.aston.hongguotv;

import android.graphics.Matrix;
import android.app.ActivityManager;
import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.os.Build;
import android.os.SystemClock;
import android.view.Gravity;
import android.view.SurfaceView;
import android.view.TextureView;
import android.view.View;
import android.widget.FrameLayout;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import androidx.media3.common.MediaItem;
import androidx.media3.common.C;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.PlaybackParameters;
import androidx.media3.common.Player;
import androidx.media3.common.Format;
import androidx.media3.common.VideoSize;
import androidx.media3.common.Tracks;
import androidx.media3.common.Timeline;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.datasource.DataSpec;
import androidx.media3.datasource.ResolvingDataSource;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.ExoPlaybackException;
import androidx.media3.exoplayer.DefaultLoadControl;
import androidx.media3.exoplayer.DefaultRenderersFactory;
import androidx.media3.exoplayer.mediacodec.MediaCodecSelector;
import androidx.media3.exoplayer.analytics.AnalyticsListener;
import androidx.media3.exoplayer.audio.AudioSink;
import androidx.media3.exoplayer.audio.DefaultAudioSink;
import androidx.media3.exoplayer.mediacodec.MediaCodecInfo;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import org.json.JSONArray;
import org.json.JSONObject;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/** UI-thread owned player. Sources share one ExoPlayer and Surface when the player configuration is unchanged. */
@android.annotation.SuppressLint("UnsafeOptInUsageError")
final class PlayerBridge implements NativePlayerAdapter {
    private static final SoftwareHevcFallbackMemory SOFTWARE_HEVC_FALLBACK_MEMORY =
            new SoftwareHevcFallbackMemory();
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final WebView web;
    private final PortraitBackdropCapture portraitBackdrop;
    private final FrameLayout holder;
    private final SharedPreferences preferences;
    private final TextureView texture;
    private final SurfaceView surface;
    private final View renderView;
    private volatile String diagnostic="{}";
    private JSONObject diagnosticFields=new JSONObject();
    private ExoPlayer player;
    private boolean playerCompatibility, playerPcmAudio, playerLive, playerForceSoftwareHevc, playerHardwareHevc;
    private Map<String,String> playerHeaders=Collections.emptyMap();
    private Session session;
    // UI owns the assignment; Media3 loaders can only read this immutable owner.
    private volatile NativeRangeOwner rangeOwner;
    private void revokeRangeOwner() {
        NativeRangeOwner previous = rangeOwner;
        rangeOwner = null;
        if (previous != null) CoreService.revokeRangeOwner(previous);
    }
    private String activateRangeOwner(Session target, String uri) {
        if (target.live || target.position > 0 || background || !target.wantsPlay || !"webview_media3".equals(BuildConfig.PLAYER_ENGINE)) return null;
        NativeRangeOwner owner = NativeRangeOwner.create(CoreService.endpoint(), uri);
        if (owner == null || !CoreService.publishRangeOwner(owner.endpoint, owner)) return null;
        rangeOwner = owner;
        return owner.key;
    }
    private DataSpec localRangeRequest(DataSpec request) {
        NativeRangeOwner owner = rangeOwner;
        if (owner == null) return request;
        Map<String,String> headers = owner.headers(CoreService.endpoint(), request.key, request.uri.toString(), request.httpMethod == DataSpec.HTTP_METHOD_GET);
        return headers.isEmpty() ? request : request.withAdditionalHeaders(headers);
    }
    private Session queuedNext;
    private long queueTransitions;
    private long nextSessionGeneration;
    private boolean destroyed, background, stopped;
    private Runnable releaseStopped;
    private Session suspendedSession;
    private float requestedSpeed = 1f;
    private float requestedVolume = 1f;
    private boolean requestedMuted = true;
    private float left, top, width, height;
    private int videoWidth, videoHeight;
    private float pixelRatio = 1;
    private Runnable timeout;
    private final Runnable progress=new Runnable(){public void run(){
        if(destroyed)return;
        if(session!=null&&player!=null&&session.firstFrame){
            Session target=session;long duration=player.getDuration(),position=player.getCurrentPosition();
            if(!target.live&&target.clock.observe(position,SystemClock.elapsedRealtime(),player.isPlaying()&&!background,player.getPlaybackParameters().speed))fail(target,"clock",0);
            else{
                updateDiagnostic(target,diagnosticFields.optString("state","playing"));
                web.evaluateJavascript("window.HongguoNativePlayback&&window.HongguoNativePlayback.progress("+JSONObject.quote(target.id)+","+position+","+Math.max(0,duration)+","+Math.max(0,player.getBufferedPosition())+")",null);
            }
        }handler.postDelayed(this,500);
    }};
    private static final class Session {
        final long generation;
        final String id;
        String diagnosticId = "";
        final List<String> urls;
        final Map<String,String> headers;
        final boolean live;
        final boolean compatibility;
        final boolean pcmAudio;
        final boolean hardwareHevc;
        final String videoCodec;
        final int sourceWidth, sourceHeight;
        final boolean automaticHardwareHevc;
        final PlaybackClock clock=new PlaybackClock();
        int candidate;
        int decoderAttempt;
        boolean wantsPlay = true, firstFrame;
        long position;
        boolean triedSoftwareHevcFallback;
        boolean forceSoftwareHevc;
        boolean softwareFallbackPending;
        boolean softwareDecoderInitialized;
        boolean hardwareDecoderInitialized;
        boolean selectedHevc;
        boolean verifiedHardwareFailure;
        boolean queuedFrameReceived;
        boolean manualQueueAdvance;
        long manualPreviousPosition, manualPreviousDuration;
        String queueParentId = "";
        long queueTransitionAt;
        Session(long generation, String id, List<String> urls, Map<String,String> headers,boolean live,boolean compatibility,
                boolean hardwareHevc,String videoCodec,int sourceWidth,int sourceHeight,boolean forceSoftwareHevc) {
            this.generation=generation;this.id=id;this.urls=urls;this.headers=headers;this.live=live;this.compatibility=compatibility;
            pcmAudio=PlaybackCodecPolicy.pcmAudio(compatibility,live,Build.VERSION.SDK_INT);
            this.hardwareHevc=hardwareHevc;this.videoCodec=videoCodec;
            this.sourceWidth=sourceWidth;this.sourceHeight=sourceHeight;
            this.automaticHardwareHevc=PlaybackCodecPolicy.automaticHardwareFirst(
                    BuildConfig.VARIANT_ID,Build.VERSION.SDK_INT,compatibility);
            this.forceSoftwareHevc=forceSoftwareHevc;
            this.triedSoftwareHevcFallback=forceSoftwareHevc;
        }
    }
    PlayerBridge(WebView web, FrameLayout holder) {
        this.web=web;this.holder=holder;
        portraitBackdrop=new PortraitBackdropCapture(web);
        preferences=web.getContext().getSharedPreferences("doudou_playback",Context.MODE_PRIVATE);
        diagnostic=preferences.getString("last_diagnostics","{}");
        // Native surface supports either primary route; the standard package defaults to Media3.
        surface=new SurfaceView(web.getContext());texture=null;renderView=surface;
        renderView.setFocusable(false);holder.addView(renderView,new FrameLayout.LayoutParams(-1,-1));
        holder.setVisibility(View.GONE);handler.postDelayed(progress,500);
        holder.addOnLayoutChangeListener((v,l,t,r,b,ol,ot,or,ob)->{
            fit();
            if(session!=null&&player!=null&&holder.getVisibility()==View.VISIBLE)
                updateDiagnostic(session,diagnosticFields.optString("state","preparing"));
        });
        web.addOnLayoutChangeListener((v,l,t,r,b,ol,ot,or,ob)->applyBounds());
    }
    static boolean nativePlaybackAvailable(int sdk) { return sdk >= (BuildConfig.ANDROID5_COMPAT ? 21 : 23); }

    /** Media3 is available as a fallback on every supported Android release. */
    @JavascriptInterface public boolean isAvailable() { return nativePlaybackAvailable(Build.VERSION.SDK_INT); }
    @JavascriptInterface public String engine() { return BuildConfig.PLAYER_ENGINE; }
    @JavascriptInterface public boolean portraitBackdropSupported() { return PortraitBackdropCapture.supported(); }
    @JavascriptInterface public void capturePortraitBackdrop(String id,String ticket) {
        if(!PortraitBackdropGeometry.validRequest(id,ticket))return;
        handler.post(()->{
            final Session target=session;
            final ExoPlayer active=player;
            final int candidate=target==null?-1:target.candidate;
            if(target==null||active==null||!target.id.equals(id)||!target.firstFrame)return;
            portraitBackdrop.request(surface,id,ticket,videoHeight>0?(double)videoWidth*pixelRatio/videoHeight:0,
                ()->!destroyed&&!background&&session==target&&player==active&&target.candidate==candidate&&target.wantsPlay&&active.isPlaying());
        });
    }

    @JavascriptInterface public void play(String loadId, String payload) {
        // Never accept arbitrary external URLs from a web page.
        if(loadId==null || !loadId.matches("[A-Za-z0-9_-]{1,80}") || payload==null || payload.length()>65536)return;
        try {
            JSONObject data=new JSONObject(payload);JSONArray list=data.optJSONArray("urls");
            List<String> urls=new ArrayList<>();
            if (list != null) for(int i=0;i<Math.min(8,list.length());i++){String url=list.optString(i);if(MediaUrlPolicy.valid(url))urls.add(url);}
            String source=data.optString("source", "");
            if (urls.isEmpty() && MediaUrlPolicy.valid(source)) urls.add(source);
            Map<String,String> headers=new HashMap<>();JSONObject supplied=data.optJSONObject("headers");
            if(supplied!=null)for(String key:new String[]{"User-Agent","Referer"}){
                String value=supplied.optString(key);if(value.length()<=512 && !value.contains("\r") && !value.contains("\n"))headers.put(key,value);
            }
            handler.post(()->{
                if(destroyed)return;
                revokeRangeOwner();
                suspendedSession=null;
                discardQueuedNext(false);
                clearTimeout();
                // Keep the native surface and ExoPlayer alive across ordinary source
                // changes. The media item is cleared below after the new session is
                // installed; callbacks for the cleared item see no matching media id.
                if(player!=null){player.setVolume(0);player.pause();player.clearMediaItems();}
                diagnosticFields=new JSONObject();videoWidth=videoHeight=0;
                boolean preferHardwareHevc=hardwareHevcPreferred();
                String videoCodec=data.optString("video_codec","");
                if(videoCodec.length()>256)videoCodec="";
                boolean rememberedSoftwareHevc="webview_media3".equals(BuildConfig.PLAYER_ENGINE)&&
                        !preferHardwareHevc&&
                        SOFTWARE_HEVC_FALLBACK_MEMORY.shouldUseSoftware(videoCodec,data.optInt("video_width"),data.optInt("video_height"),SystemClock.elapsedRealtime());
                session=new Session(++nextSessionGeneration,loadId,urls,headers,"hls".equals(data.optString("format")),
                        "compatibility".equals(decoderMode()),preferHardwareHevc,videoCodec,data.optInt("video_width"),data.optInt("video_height"),rememberedSoftwareHevc);
                String diagnosticId=data.optString("diagnostic_id","");
                if(diagnosticId.matches("[A-Za-z0-9_-]{1,120}"))session.diagnosticId=diagnosticId;
                session.position=PlaybackStart.positionMs(data.optDouble("start_position",0),session.live);
                session.wantsPlay=!data.optBoolean("paused",false);
                if(urls.isEmpty()){event(session,"error");return;}
                if(!applyBounds()){fail(session,"display",0);return;}
                if(!preferences.edit().putBoolean("playback_active",Build.VERSION.SDK_INT<=23&&!session.live).commit()){
                    fail(session,"settings",0);return;
                }
                holder.setVisibility(View.VISIBLE);startCandidate(session);
            });
        } catch(Exception ignored){handler.post(()->{if(!destroyed)send(loadId,"error");});}
    }
    private void startCandidate(Session target) {
        if(destroyed||session!=target)return;
        revokeRangeOwner();
        discardQueuedNext(true);
        target.firstFrame=false;target.clock.reset();videoWidth=videoHeight=0;
        target.selectedHevc=false;target.hardwareDecoderInitialized=false;target.softwareDecoderInitialized=false;
        if(texture!=null)texture.setTransform(new Matrix());
        else surface.setLayoutParams(new FrameLayout.LayoutParams(-1,-1,Gravity.CENTER));
        ExoPlayer active=ensurePlayer(target);
        if(active==null||session!=target)return;
        active.setVolume(requestedMuted ? 0 : requestedVolume);
        active.setPlaybackParameters(new PlaybackParameters(requestedSpeed));
        active.pause();
        active.clearMediaItems();
        event(target,"buffering");
        String uri=target.urls.get(target.candidate);
        String rangeKey=activateRangeOwner(target,uri);
        MediaItem.Builder mediaItem=new MediaItem.Builder()
            .setMediaId(mediaId(target))
            .setUri(uri)
            .setMimeType(target.live?MimeTypes.APPLICATION_M3U8:MimeTypes.VIDEO_MP4);
        if(rangeKey!=null)mediaItem.setCustomCacheKey(rangeKey);
        MediaItem item=mediaItem.build();
        active.setMediaItem(item,target.position);
        active.prepare();active.setPlayWhenReady(target.wantsPlay&&!background);
        timeout=()->{if(session==target&&player==active&&currentMediaMatches(target)&&!target.firstFrame&&!background)firstFrameTimedOut(target,active);};
        handler.postDelayed(timeout,25000);
    }

    @JavascriptInterface public boolean supportsEpisodeQueue() {
        return "webview_media3".equals(engine()) && primaryPlayback();
    }

    /** One already prepared local file, owned by the exact current source. */
    @JavascriptInterface public void queueNext(String parentId,String nextId,String payload) {
        if(parentId==null||nextId==null||!parentId.matches("[A-Za-z0-9_-]{1,80}")||
                !nextId.matches("[A-Za-z0-9_-]{1,80}")||parentId.equals(nextId)||payload==null||payload.length()>4096)return;
        try {
            JSONObject data=new JSONObject(payload);
            String source=data.optString("source","");
            if(!MediaUrlPolicy.valid(source))return;
            handler.post(()->{
                Session current=session;
                JSONObject result=new JSONObject();
                try{result.put("id",nextId);}catch(Exception ignored){}
                boolean forceSoftware=!hardwareHevcPreferred()&&SOFTWARE_HEVC_FALLBACK_MEMORY.shouldUseSoftware(data.optString("video_codec",""),data.optInt("video_width"),data.optInt("video_height"),SystemClock.elapsedRealtime());
                if(destroyed||background||!supportsEpisodeQueue()||current==null||!current.id.equals(parentId)||
                        !current.firstFrame||!current.wantsPlay||current.live||player==null||!currentMediaMatches(current)||
                        player.getPlaybackState()==Player.STATE_ENDED||player.getMediaItemCount()!=1||queuedNext!=null||
                        current.compatibility!="compatibility".equals(decoderMode())||current.hardwareHevc!=hardwareHevcPreferred()||
                        !Media3QueuePolicy.compatible(current.videoCodec,data.optString("video_codec",""),videoWidth,videoHeight,
                            data.optInt("video_width"),data.optInt("video_height"),playerForceSoftwareHevc,forceSoftware)) {
                    send(parentId,"queue-unavailable",result);return;
                }
                Session next=new Session(++nextSessionGeneration,nextId,Collections.singletonList(source),current.headers,
                        false,current.compatibility,current.hardwareHevc,data.optString("video_codec",""),data.optInt("video_width"),data.optInt("video_height"),forceSoftware);
                next.queueParentId=parentId;
                String diagnosticId=data.optString("diagnostic_id","");
                if(diagnosticId.matches("[A-Za-z0-9_-]{1,120}"))next.diagnosticId=diagnosticId;
                queuedNext=next;
                try {
                    player.addMediaItem(new MediaItem.Builder().setMediaId(mediaId(next)).setUri(source)
                            .setMimeType(MimeTypes.VIDEO_MP4).build());
                    send(parentId,"queue-ready",result);
                }catch(Exception ignored){discardQueuedNext(false);send(parentId,"queue-unavailable",result);}
            });
        }catch(Exception ignored){}
    }

    /** Explicit D-pad next uses an acknowledged, already prepared successor only. */
    @JavascriptInterface public void advanceQueuedNext(String parentId,String nextId) {
        if(parentId==null||nextId==null||!parentId.matches("[A-Za-z0-9_-]{1,80}")||!nextId.matches("[A-Za-z0-9_-]{1,80}"))return;
        handler.post(()->{
            Session current=session,next=queuedNext;
            ExoPlayer active=player;
            if(destroyed||background||!supportsEpisodeQueue()||current==null||next==null||
                    active==null||!current.id.equals(parentId)||!next.id.equals(nextId)||
                    !next.queueParentId.equals(parentId)||!currentMediaMatches(current)||
                    !current.firstFrame||!active.hasNextMediaItem()){
                if(next!=null&&next.id.equals(nextId)&&next.queueParentId.equals(parentId))discardQueuedNext(false);
                try{send(parentId,"queue-unavailable",new JSONObject().put("id",nextId));}catch(Exception ignored){}
                return;
            }
            if(next.manualQueueAdvance)return;
            next.manualQueueAdvance=true;
            next.manualPreviousPosition=Math.max(0,active.getCurrentPosition());
            next.manualPreviousDuration=Math.max(next.manualPreviousPosition,active.getDuration());
            try{
                revokeRangeOwner();
                active.seekToNextMediaItem();
                active.play();
            }catch(RuntimeException ignored){
                next.manualQueueAdvance=false;
                discardQueuedNext(false);
                try{send(parentId,"queue-unavailable",new JSONObject().put("id",nextId));}catch(Exception ignoredSend){}
            }
        });
    }

    @JavascriptInterface public void cancelQueuedNext(String parentId,String nextId) {
        handler.post(()->{
            if(queuedNext!=null&&queuedNext.queueParentId.equals(parentId)&&queuedNext.id.equals(nextId))
                discardQueuedNext(false);
            // A user command may win in JS just after the native boundary.
            // Do not let a refused successor continue playing behind that command.
            if(session!=null&&session.queueParentId.equals(parentId)&&session.id.equals(nextId)&&player!=null){
                revokeRangeOwner();session.wantsPlay=false;player.pause();
            }
        });
    }

    private void discardQueuedNext(boolean notify) {
        Session old=queuedNext;
        if(old==null)return;
        // The playback thread can advance before its listener message reaches
        // this handler. Preserve that boundary so JS can defer/recover it;
        // otherwise backgrounding at this instant strands the old session.
        if(player!=null&&player.getCurrentMediaItem()!=null&&mediaId(old).equals(player.getCurrentMediaItem().mediaId)){
            advanceQueuedNext(player,player.getCurrentMediaItem(),old.manualQueueAdvance?Player.MEDIA_ITEM_TRANSITION_REASON_SEEK:Player.MEDIA_ITEM_TRANSITION_REASON_AUTO);
            return;
        }
        queuedNext=null;
        if(player!=null&&player.getMediaItemCount()>1&&player.getCurrentMediaItemIndex()==0)
            player.removeMediaItems(1,player.getMediaItemCount());
        if(notify){
            try{send(old.queueParentId,"queue-unavailable",new JSONObject().put("id",old.id));}catch(Exception ignored){}
        }
    }

    private void advanceQueuedNext(ExoPlayer active,MediaItem item,int reason) {
        Session next=queuedNext,current=session;
        if(destroyed||player!=active||next==null||current==null||item==null||
                !next.queueParentId.equals(current.id)||!mediaId(next).equals(item.mediaId))return;
        boolean eligible=!background&&supportsEpisodeQueue();
        boolean automatic=eligible&&reason==Player.MEDIA_ITEM_TRANSITION_REASON_AUTO;
        boolean manual=eligible&&reason==Player.MEDIA_ITEM_TRANSITION_REASON_SEEK&&next.manualQueueAdvance;
        revokeRangeOwner();
        if(!automatic&&!manual)active.pause();
        clearTimeout();queuedNext=null;
        next.wantsPlay=manual||current.wantsPlay;
        next.queueTransitionAt=SystemClock.elapsedRealtime();
        session=next;diagnosticFields=new JSONObject();queueTransitions++;
        try{
            JSONObject boundary=new JSONObject().put("id",next.id).put("automatic",automatic).put("manual",manual);
            if(manual)boundary.put("previous_position_ms",next.manualPreviousPosition).put("previous_duration_ms",next.manualPreviousDuration);
            send(current.id,"queue-transition",boundary);
        }catch(Exception ignored){}
        // Retire the finished item as soon as the successor owns playback.
        int index=active.getCurrentMediaItemIndex();
        if(index>0)active.removeMediaItems(0,index);
        if(next.queuedFrameReceived)renderedFirstFrame(active,next);
        if(next.firstFrame)return;
        timeout=()->{if(session==next&&player==active&&!next.firstFrame&&!background)firstFrameTimedOut(next,active);};
        handler.postDelayed(timeout,25000);
    }
    private ExoPlayer ensurePlayer(Session target) {
        if(player!=null&&playerCompatibility==target.compatibility&&playerPcmAudio==target.pcmAudio&&playerLive==target.live&&playerHeaders.equals(target.headers)&&playerForceSoftwareHevc==target.forceSoftwareHevc&&playerHardwareHevc==target.hardwareHevc)return player;
        releasePlayer();
        final Session configuredTarget=target;
        DefaultHttpDataSource.Factory source=new DefaultHttpDataSource.Factory()
            .setConnectTimeoutMs(10000).setReadTimeoutMs(120000).setDefaultRequestProperties(target.headers);
        MediaCodecSelector selector=(mime,secure,tunnel)->{
                if(!PlaybackCodecPolicy.allowsDecoder(mime))return Collections.emptyList();
                List<MediaCodecInfo> software=new ArrayList<>();
                List<MediaCodecInfo> hardware=new ArrayList<>();
                for(MediaCodecInfo info:MediaCodecSelector.DEFAULT.getDecoderInfos(mime,secure,tunnel)) {
                    if(PlaybackCodecPolicy.excludesDecoderForSoftwareHevc(
                            configuredTarget.forceSoftwareHevc, mime, info.name))continue;
                    if(PlaybackCodecPolicy.allowsInMode(mime,info.name,configuredTarget.compatibility||configuredTarget.pcmAudio&&"audio/mp4a-latm".equals(mime))) {
                        if(PlaybackCodecPolicy.platformSoftware(info.name)||
                                configuredTarget.automaticHardwareHevc&&MimeTypes.VIDEO_H265.equals(mime)&&!info.hardwareAccelerated)
                            software.add(info);
                        else hardware.add(info);
                    }
                }
                return PlaybackCodecPolicy.decoderOrder(mime,Build.VERSION.SDK_INT,
                        configuredTarget.hardwareHevc||configuredTarget.automaticHardwareHevc&&!configuredTarget.forceSoftwareHevc,hardware,software);
            };
        DefaultRenderersFactory renderers=PlayerRendererPolicy.create(web.getContext(),
                configuredTarget.forceSoftwareHevc, configuredTarget.pcmAudio, selector);
        ExoPlayer.Builder builder=new ExoPlayer.Builder(web.getContext(),renderers)
            .setMediaSourceFactory(new DefaultMediaSourceFactory(new ResolvingDataSource.Factory(source,this::localRangeRequest)));
        if(configuredTarget.live){
            // Live streams need a short startup cushion, not the VOD default.
            // Keep it bounded and retain a larger cushion for rebuffering.
            builder.setLoadControl(new DefaultLoadControl.Builder()
                .setBufferDurationsMs(3000,10000,750,1500)
                .setBackBuffer(0,false).build());
        }else{
            ActivityManager memory=(ActivityManager)web.getContext().getSystemService(Context.ACTIVITY_SERVICE);
            boolean lowRam=memory==null||memory.isLowRamDevice();
            int heapMiB=memory==null?128:memory.getMemoryClass();
            builder.setLoadControl(new DefaultLoadControl.Builder()
                .setBufferDurationsMs(PlaybackMemoryPolicy.MIN_BUFFER_MS,PlaybackMemoryPolicy.MAX_BUFFER_MS,
                    PlaybackMemoryPolicy.START_BUFFER_MS,PlaybackMemoryPolicy.RESUME_BUFFER_MS)
                .setBackBuffer(PlaybackMemoryPolicy.backBufferMs(lowRam,heapMiB),true)
                .setTargetBufferBytes(PlaybackMemoryPolicy.targetBytes(lowRam,heapMiB))
                .setPrioritizeTimeOverSizeThresholds(false).build());
        }
        ExoPlayer active=builder.build();
        player=active;playerCompatibility=target.compatibility;playerPcmAudio=target.pcmAudio;playerLive=target.live;playerForceSoftwareHevc=target.forceSoftwareHevc;playerHardwareHevc=target.hardwareHevc;playerHeaders=new HashMap<>(target.headers);
        if(surface!=null)active.setVideoSurfaceView(surface);else active.setVideoTextureView(texture);
        active.setPlaybackParameters(PlaybackParameters.DEFAULT);
        active.setVolume(requestedMuted ? 0 : requestedVolume);
        active.addAnalyticsListener(new AnalyticsListener(){
            private void decoder(String field,String name){
                Session current=session;
                if(current==null||player!=active||!currentMediaMatches(current))return;
                try{
                    diagnosticFields.put(field,name);
                    Format video=active.getVideoFormat();
                    if("video_decoder".equals(field)){
                        current.softwareDecoderInitialized=PlaybackCodecPolicy.platformSoftware(name);
                        current.hardwareDecoderInitialized=!current.softwareDecoderInitialized;
                    }
                    if("video_decoder".equals(field)&&configuredTarget.forceSoftwareHevc&&video!=null
                            &&MimeTypes.VIDEO_H265.equals(video.sampleMimeType)&&PlaybackCodecPolicy.platformSoftware(name)){
                        diagnosticFields.put("hevc_software_retry","initialized");
                    }
                }catch(Exception ignored){}
                updateDiagnostic(current,"preparing");saveDiagnostic();
            }
            @Override public void onRenderedFirstFrame(AnalyticsListener.EventTime time,Object output,long renderTimeMs){
                if(player!=active||destroyed)return;
                MediaItem item=null;
                if(time.windowIndex>=0&&time.windowIndex<time.timeline.getWindowCount())
                    item=time.timeline.getWindow(time.windowIndex,new Timeline.Window()).mediaItem;
                Session next=queuedNext;
                if(next!=null&&item!=null&&mediaId(next).equals(item.mediaId)){
                    // Decoding/output may run ahead of the timeline transition.
                    // Keep that real frame evidence on its own successor only.
                    next.queuedFrameReceived=true;
                    return;
                }
                Session current=session;
                if(current!=null&&!current.queueParentId.isEmpty()&&item!=null&&mediaId(current).equals(item.mediaId))
                    renderedFirstFrame(active,current);
            }
            @Override public void onVideoDecoderInitialized(AnalyticsListener.EventTime time,String name,long timestamp,long duration){decoder("video_decoder",name);}
            @Override public void onAudioDecoderInitialized(AnalyticsListener.EventTime time,String name,long timestamp,long duration){decoder("audio_decoder",name);}
        });
        active.addListener(new Player.Listener(){
            private boolean current(){Session current=session;return !destroyed&&current!=null&&player==active&&currentMediaMatches(current);}
            @Override public void onMediaItemTransition(MediaItem item,int reason){advanceQueuedNext(active,item,reason);}
            @Override public void onTracksChanged(Tracks tracks){
                Session current=session;
                if(current()){
                    recordTrackDiagnostics(current,tracks);
                    current.selectedHevc=selectedHevc(tracks,false);
                }
                if(current()&&!tracks.getGroups().isEmpty()&&!tracks.isTypeSelected(C.TRACK_TYPE_VIDEO)){
                    if(current.automaticHardwareHevc&&selectedHevc(tracks,true)){
                        current.selectedHevc=true;
                        if(PlaybackCodecPolicy.shouldRetryModernHevc(true,true,current.firstFrame,
                                current.triedSoftwareHevcFallback,current.softwareDecoderInitialized,true)&&retrySoftwareHevc(current,false))return;
                    }
                    fail(current,"decoder",PlaybackException.ERROR_CODE_DECODING_FORMAT_UNSUPPORTED);
                    return;
                }
                // Keep the legacy/compatibility policy, but a modern vendor
                // decoder must actually fail, not merely advertise a level mismatch.
                if(current()&&!current.automaticHardwareHevc&&PlaybackCodecPolicy.shouldRetryHevcSoftwareFallback(
                        hasExceedsCapabilitiesHevc(tracks), current.firstFrame, current.triedSoftwareHevcFallback, current.hardwareHevc)){
                    retrySoftwareHevc(current,false);
                }
            }
            @Override public void onVideoSizeChanged(VideoSize size){if(current()){videoWidth=size.width;videoHeight=size.height;pixelRatio=size.pixelWidthHeightRatio;fit();}}
            @Override public void onRenderedFirstFrame(){
                Session current=session;
                // Preserve the established callback for every ordinary source.
                // Only queued sources need AnalyticsListener's period identity.
                if(queuedNext==null&&current!=null&&current.queueParentId.isEmpty()&&current())renderedFirstFrame(active,current);
            }
            @Override public void onPlaybackStateChanged(int state){
                if(!current())return;
                Session current=session;
                if(state==Player.STATE_BUFFERING){current.clock.reset();event(current,"buffering");}
                if(state==Player.STATE_READY&&current.firstFrame)event(current,current.wantsPlay?"playing":"paused");
                if(state==Player.STATE_ENDED){revokeRangeOwner();event(current,"ended");markInactive();}
            }
            @Override public void onIsPlayingChanged(boolean playing){Session current=session;if(current()){if(!playing)current.clock.reset();else if(current.firstFrame)event(current,"playing");}}
            @Override public void onPositionDiscontinuity(Player.PositionInfo oldPosition,Player.PositionInfo newPosition,int reason){if(current()){Session current=session;current.clock.reset();if(current.firstFrame&&reason==Player.DISCONTINUITY_REASON_SEEK)revokeRangeOwner();}}
            @Override public void onPlayerError(PlaybackException error){
                if(!current())return;
                revokeRangeOwner();
                Session current=session;
                String kind=PlaybackCodecPolicy.failureKind(error.errorCode);
                if("decoder".equals(kind)){
                    Format failedFormat=error instanceof ExoPlaybackException?((ExoPlaybackException)error).rendererFormat:null;
                    boolean hevcFailure=failedFormat!=null&&MimeTypes.VIDEO_H265.equals(failedFormat.sampleMimeType);
                    if(hevcFailure)current.selectedHevc=true;
                    if(!hevcFailure||!tryModernSoftwareHevc(current,true))fail(current,kind,error.errorCode);
                }else retry(current,kind,error.errorCode);
            }
        });
        return active;
    }
    private void renderedFirstFrame(ExoPlayer active,Session current){
        if(destroyed||session!=current||player!=active||!currentMediaMatches(current))return;current.firstFrame=true;clearTimeout();
        if(current.softwareFallbackPending&&current.verifiedHardwareFailure&&current.softwareDecoderInitialized&&
                "webview_media3".equals(BuildConfig.PLAYER_ENGINE)){
            Format video=active.getVideoFormat();
            if(video!=null&&MimeTypes.VIDEO_H265.equals(video.sampleMimeType)){
                String actualCodec=video.codecs;
                if(current.sourceWidth==video.width&&current.sourceHeight==video.height)
                    SOFTWARE_HEVC_FALLBACK_MEMORY.rememberSuccessfulFallback(current.videoCodec,actualCodec,video.width,video.height,SystemClock.elapsedRealtime());
                current.softwareFallbackPending=false;
            }
        }
        JSONObject frame = new JSONObject();
        try { frame.put("width", videoWidth).put("height", videoHeight); } catch (Exception ignored) {}
        if(current.queueTransitionAt>0&&!diagnosticFields.has("queue_first_frame_ms"))try{
            diagnosticFields.put("queue_first_frame_ms",Math.max(0,SystemClock.elapsedRealtime()-current.queueTransitionAt));
        }catch(Exception ignored){}
        // Keep audio held until the HTML cover has painted. If the
        // device reports the first frame before STATE_READY or
        // onIsPlayingChanged, emit playing here as well; otherwise
        // the page can keep its loading cover while the clock moves.
        active.setVolume(requestedMuted ? 0 : requestedVolume);
        event(current,"frame", frame);
        if(!current.wantsPlay) event(current,"paused");
        else if(active.isPlaying()) event(current,"playing");
    }

    private void recordTrackDiagnostics(Session target,Tracks tracks){
        if(session!=target)return;
        Format selectedVideo=null;int selectedSupport=-1;boolean selected=false;int videoTracks=0;
        StringBuilder unselectedHevc=new StringBuilder();
        for(Tracks.Group group:tracks.getGroups()){
            if(group.getType()!=C.TRACK_TYPE_VIDEO)continue;
            for(int i=0;i<group.length;i++){
                videoTracks++;
                Format format=group.getTrackFormat(i);int support=group.getTrackSupport(i);
                if(group.isTrackSelected(i)){
                    selected=true;selectedVideo=format;selectedSupport=support;
                }else if(MimeTypes.VIDEO_H265.equals(format.sampleMimeType)&&unselectedHevc.length()<768){
                    if(unselectedHevc.length()>0)unselectedHevc.append(' ');
                    unselectedHevc.append(describeFormat(format)).append('=').append(supportName(support));
                }
            }
        }
        try{
            diagnosticFields.put("video_track",selectedVideo==null?"无":describeFormat(selectedVideo))
                .put("track_support",selectedVideo==null?"-":supportName(selectedSupport))
                .put("track_selected",selected?"是":"否")
                .put("video_track_count",videoTracks);
            if(unselectedHevc.length()>0)diagnosticFields.put("unselected_hevc",unselectedHevc.toString());
            else diagnosticFields.remove("unselected_hevc");
        }catch(Exception ignored){}
        updateDiagnostic(target,diagnosticFields.optString("state","preparing"));saveDiagnostic();
    }
    private boolean hasExceedsCapabilitiesHevc(Tracks tracks){
        for(Tracks.Group group:tracks.getGroups()){
            if(group.getType()!=C.TRACK_TYPE_VIDEO)continue;
            for(int i=0;i<group.length;i++){
                if(!group.isTrackSelected(i))continue;
                Format format=group.getTrackFormat(i);
                if(MimeTypes.VIDEO_H265.equals(format.sampleMimeType)&&group.getTrackSupport(i)==C.FORMAT_EXCEEDS_CAPABILITIES){
                    return true;
                }
            }
        }
        return false;
    }
    private boolean selectedHevc(Tracks tracks,boolean includeUnselected){
        for(Tracks.Group group:tracks.getGroups()){
            if(group.getType()!=C.TRACK_TYPE_VIDEO)continue;
            for(int i=0;i<group.length;i++){
                if((includeUnselected||group.isTrackSelected(i))&&
                        MimeTypes.VIDEO_H265.equals(group.getTrackFormat(i).sampleMimeType))return true;
            }
        }
        return false;
    }
    private void firstFrameTimedOut(Session target,ExoPlayer active){
        // A slow network/preparation alone is not evidence of a broken decoder.
        boolean decoderHadData=active.getPlaybackState()==Player.STATE_READY||
                active.getBufferedPosition()-active.getCurrentPosition()>=2000;
        if(!tryModernSoftwareHevc(target,target.hardwareDecoderInitialized&&decoderHadData))
            retry(target,"first_frame_timeout",0);
    }
    private boolean tryModernSoftwareHevc(Session target,boolean actualFailure){
        if(!PlaybackCodecPolicy.shouldRetryModernHevc(target.automaticHardwareHevc,target.selectedHevc,
                target.firstFrame,target.triedSoftwareHevcFallback,target.softwareDecoderInitialized,actualFailure))return false;
        return retrySoftwareHevc(target,true);
    }
    private boolean retrySoftwareHevc(Session target,boolean verifiedFailure){
        if(session!=target||destroyed||target.triedSoftwareHevcFallback||target.hardwareHevc)return false;
        boolean hasSoftwareHevc=false,hasHardwareHevc=false;
        try{
            for(MediaCodecInfo info:MediaCodecSelector.DEFAULT.getDecoderInfos(MimeTypes.VIDEO_H265,false,false)){
                if(PlaybackCodecPolicy.platformSoftware(info.name))hasSoftwareHevc=true;
                else if(info.hardwareAccelerated)hasHardwareHevc=true;
            }
        }catch(Exception ignored){}
        // If the modern selector had no hardware choice, it already exposed
        // software. Do not retry the same decoder in disguise.
        if(!hasSoftwareHevc||target.automaticHardwareHevc&&!hasHardwareHevc)return false;
        clearTimeout();
        target.triedSoftwareHevcFallback=true;
        target.forceSoftwareHevc=true;
        target.softwareFallbackPending=true;
        target.verifiedHardwareFailure=verifiedFailure;
        target.decoderAttempt++;
        if(player!=null&&!target.live)target.position=Math.max(target.position,Math.max(0,player.getCurrentPosition()));
        // Drop data from the hardware attempt; video_decoder is populated only
        // when Media3 confirms which decoder the retry actually initialized.
        try{
            for(String key:new String[]{"video_decoder","audio_decoder","video_track","track_support",
                    "track_selected","video_track_count","unselected_hevc","video_mime","audio_mime",
                    "sample_rate","channels"})diagnosticFields.remove(key);
            diagnosticFields.put("hevc_software_retry","requested");
        }catch(Exception ignored){}
        // Restart with software HEVC only
        startCandidate(target);
        return true;
    }
    private static String supportName(int support){
        switch(support){
            case C.FORMAT_HANDLED:return "FORMAT_HANDLED";
            case C.FORMAT_EXCEEDS_CAPABILITIES:return "FORMAT_EXCEEDS_CAPABILITIES";
            case C.FORMAT_UNSUPPORTED_DRM:return "FORMAT_UNSUPPORTED_DRM";
            case C.FORMAT_UNSUPPORTED_SUBTYPE:return "FORMAT_UNSUPPORTED_SUBTYPE";
            case C.FORMAT_UNSUPPORTED_TYPE:return "FORMAT_UNSUPPORTED_TYPE";
            default:return "UNKNOWN("+support+")";
        }
    }
    private static String describeFormat(Format format){
        StringBuilder value=new StringBuilder();
        value.append(format.sampleMimeType==null?"?":format.sampleMimeType);
        if(format.codecs!=null&&!format.codecs.isEmpty())value.append(" [").append(format.codecs).append(']');
        if(format.width>0&&format.height>0)value.append(" · ").append(format.width).append('x').append(format.height);
        if(format.frameRate>0)value.append(" · ").append(Math.round(format.frameRate)).append("fps");
        if(format.colorInfo!=null)value.append(" · ").append(format.colorInfo.toLogString());
        return value.toString();
    }
    private void retry(Session target,String kind,int code){
        clearTimeout();if(session!=target)return;
        if(player!=null&&target.firstFrame&&!target.live)target.position=Math.max(0,player.getCurrentPosition());
        if(++target.candidate<target.urls.size()){
            // A different candidate must get its own hardware attempt.
            if(target.automaticHardwareHevc){
                target.forceSoftwareHevc=false;target.triedSoftwareHevcFallback=false;
                target.softwareFallbackPending=false;target.verifiedHardwareFailure=false;
            }
            startCandidate(target);
        }
        else fail(target,kind,code);
    }
    private void fail(Session target,String kind,int code){
        if(session!=target)return;
        try{diagnosticFields.put("error_kind",kind).put("error_code",code);}catch(Exception ignored){}
        updateDiagnostic(target,"error");
        saveDiagnostic();
        releasePlayer();holder.setVisibility(View.GONE);
        markInactive();
        try{JSONObject detail=new JSONObject().put("kind",kind);if(code>0)detail.put("code",code);
            web.evaluateJavascript("window.HongguoNativePlayback&&window.HongguoNativePlayback.event("+JSONObject.quote(target.id)+",\"error\","+detail.toString()+")",null);
        }catch(Exception ignored){event(target,"error");}
    }
    @JavascriptInterface public void begin(String id){handler.post(()->{if(!destroyed){suspendedSession=null;releasePlayer();markInactive();session=null;holder.setVisibility(View.GONE);}});}
    @JavascriptInterface public void beginPreservingPlayer(String id){handler.post(()->{
        if(destroyed)return;
        revokeRangeOwner();
        suspendedSession=null;
        discardQueuedNext(true);
        boolean primary=PlayerRendererPolicy.primaryPlayback()||
                PlaybackRoutePreferencePolicy.primary(engine(),isAvailable(),playbackMode());
        if(!primary){releasePlayer();markInactive();session=null;holder.setVisibility(View.GONE);return;}
        clearTimeout();
        markInactive();
        session=null;
        if(player!=null){
            player.setVolume(0);
            player.pause();
            player.clearMediaItems();
            holder.setVisibility(View.VISIBLE);
        }else{
            holder.setVisibility(View.GONE);
        }
    });}
    @JavascriptInterface public void stop(){handler.post(()->{suspendedSession=null;releasePlayer();markInactive();session=null;holder.setVisibility(View.GONE);});}
    @JavascriptInterface public void pause(){handler.post(()->{revokeRangeOwner();if(session!=null){session.clock.reset();session.wantsPlay=false;clearTimeout();if(player!=null)player.pause();if(session.firstFrame)event(session,"paused");}});}
    @JavascriptInterface public void setSpeed(double speed){
        if(Double.isNaN(speed)||Double.isInfinite(speed)||speed<=0||speed>4)return;
        handler.post(()->{requestedSpeed=(float)speed;if(session!=null)session.clock.reset();if(player!=null)player.setPlaybackParameters(new PlaybackParameters(requestedSpeed));});
    }
    @JavascriptInterface public void setVolume(double volume, boolean muted){
        if(Double.isNaN(volume)||Double.isInfinite(volume))return;
        final float value=(float)Math.max(0,Math.min(1,volume));
        handler.post(()->{requestedVolume=value;requestedMuted=muted;if(player!=null)player.setVolume(muted?0:value);});
    }
    @JavascriptInterface public void resume(){handler.post(()->{if(session!=null){session.wantsPlay=true;if(player!=null&&!background)player.play();if(session.firstFrame)event(session,"playing");}});}
    @JavascriptInterface public void seekBy(int seconds){handler.post(()->{if(player!=null&&session!=null&&!session.live&&session.firstFrame){long duration=player.getDuration();long position=player.getCurrentPosition()+Math.max(-60,Math.min(60,seconds))*1000L;revokeRangeOwner();player.seekTo(Math.max(0,duration>0?Math.min(duration,position):position));}});}
    @JavascriptInterface public void seekTo(double seconds){if(Double.isNaN(seconds)||Double.isInfinite(seconds)||seconds<0)return;handler.post(()->{if(player!=null&&session!=null&&!session.live&&session.firstFrame){long duration=player.getDuration();if(duration>0){revokeRangeOwner();player.seekTo((long)Math.min(duration,seconds*1000));}}});}
    @JavascriptInterface public void bounds(float l,float t,float w,float h){handler.post(()->{
        if(!PlaybackBounds.valid(l,t,w,h))return;
        if(!PlaybackBounds.visible(Math.round(web.getWidth()*w),Math.round(web.getHeight()*h)))return;
        left=Math.max(0,Math.min(1,l));top=Math.max(0,Math.min(1,t));
        width=Math.max(0,Math.min(1-left,w));height=Math.max(0,Math.min(1-top,h));applyBounds();
    });}
    private boolean applyBounds(){
        if(!PlaybackBounds.valid(left,top,width,height))return false;
        int viewW=Math.round(web.getWidth()*width),viewH=Math.round(web.getHeight()*height);
        if(!PlaybackBounds.visible(viewW,viewH))return false;
        FrameLayout.LayoutParams layout=new FrameLayout.LayoutParams(viewW,viewH);
        layout.leftMargin=Math.round(web.getWidth()*left);layout.topMargin=Math.round(web.getHeight()*top);holder.setLayoutParams(layout);
        return true;
    }
    private void fit(){
        if(videoWidth<=0||videoHeight<=0||holder.getWidth()<=0||holder.getHeight()<=0)return;
        float w=holder.getWidth(),h=holder.getHeight(),aspect=videoWidth*pixelRatio/videoHeight;
        float fitW=Math.min(w,h*aspect),fitH=fitW/aspect;
        if(surface!=null){
            int targetW=Math.max(1,Math.round(fitW)),targetH=Math.max(1,Math.round(fitH));
            if(surface.getLayoutParams().width!=targetW||surface.getLayoutParams().height!=targetH)surface.setLayoutParams(new FrameLayout.LayoutParams(targetW,targetH,Gravity.CENTER));
        }else{Matrix transform=new Matrix();transform.setScale(fitW/w,fitH/h,w/2,h/2);texture.setTransform(transform);}
    }
    private void updateDiagnostic(Session target,String state){
        if(session!=target)return;
        try{
            diagnosticFields.put("diagnostic_id",target.diagnosticId).put("state",state).put("surface",surface!=null?"SurfaceView":"TextureView")
                .put("mode",target.compatibility?"compatibility":"standard")
                .put("audio_output",target.pcmAudio?"PCM":"system")
                .put("clock_ratio",target.clock.ratio())
                .put("first_frame",target.firstFrame).put("width",videoWidth).put("height",videoHeight);
            diagnosticFields.put("queue_transitions",queueTransitions).put("next_queued",queuedNext!=null);
            if(supportsHardwareHevcPreference())diagnosticFields.put("hevc_hardware_preferred",target.hardwareHevc);
            if(target.automaticHardwareHevc)diagnosticFields.put("hevc_auto_hardware_first",true);
            if(PlaybackBounds.visible(holder.getWidth(),holder.getHeight())&&holder.getVisibility()==View.VISIBLE)
                diagnosticFields.put("view_width",holder.getWidth()).put("view_height",holder.getHeight())
                    .put("render_width",renderView.getWidth()).put("render_height",renderView.getHeight());
            if(player!=null){
                diagnosticFields.put("speed",player.getPlaybackParameters().speed);
                androidx.media3.common.Format video=player.getVideoFormat(),audio=player.getAudioFormat();
                if(video!=null)diagnosticFields.put("video_mime",video.sampleMimeType);
                if(audio!=null)diagnosticFields.put("audio_mime",audio.sampleMimeType).put("sample_rate",audio.sampleRate).put("channels",audio.channelCount);
            }
            diagnostic=diagnosticFields.toString();
        }catch(Exception ignored){}
    }
    @JavascriptInterface public String diagnostics(){return diagnostic;}
    @JavascriptInterface public boolean supportsPlaybackMode(){
        return PlaybackRoutePreferencePolicy.supported(engine(),isAvailable());
    }
    @JavascriptInterface public String defaultPlaybackMode(){
        return PlaybackRoutePreferencePolicy.defaultMode(BuildConfig.VARIANT_ID);
    }
    @JavascriptInterface public String playbackMode(){
        return PlaybackRoutePreferencePolicy.normalize(preferences.getString("playback_route",null), BuildConfig.VARIANT_ID);
    }
    @JavascriptInterface public void setPlaybackMode(String mode){
        if(!supportsPlaybackMode()||!PlaybackRoutePreferencePolicy.valid(mode))
            throw new IllegalArgumentException("invalid playback route");
        if(!preferences.edit().putString("playback_route",mode).commit())
            throw new IllegalStateException("playback route was not saved");
    }
    @JavascriptInterface public boolean primaryPlayback(){
        return PlayerRendererPolicy.primaryPlayback()
                || PlaybackRoutePreferencePolicy.primary(engine(),isAvailable(),playbackMode());
    }
    @JavascriptInterface public String decoderMode(){return preferences.getString("decoder_mode","standard");}
    @JavascriptInterface public boolean supportsHardwareHevcPreference(){return "webview_media3".equals(engine())&&PlaybackCodecPolicy.supportsHardwareHevcPreference(Build.VERSION.SDK_INT);}
    @JavascriptInterface public boolean hardwareHevcPreferred(){return supportsHardwareHevcPreference()&&preferences.getBoolean("hevc_hardware_priority",false);}
    @JavascriptInterface public void setHardwareHevcPreferred(boolean enabled){
        if(supportsHardwareHevcPreference())preferences.edit().putBoolean("hevc_hardware_priority",enabled).apply();
    }
    @JavascriptInterface public boolean safeStart(){
        return Build.VERSION.SDK_INT<=23&&(!preferences.getBoolean("playback_setup_v2",false)||preferences.getBoolean("playback_active",false));
    }
    @JavascriptInterface public void setDecoderMode(String mode){
        if("standard".equals(mode)||"compatibility".equals(mode))preferences.edit().putString("decoder_mode",mode).putBoolean("playback_setup_v2",true).apply();
    }
    private void saveDiagnostic(){preferences.edit().putString("last_diagnostics",diagnostic).apply();}
    private void markInactive(){
        if(session!=null)saveDiagnostic();
        preferences.edit().putBoolean("playback_active",false).apply();
    }
    private void event(Session target,String name){ event(target,name,null); }
    private void event(Session target,String name,JSONObject detail){if(session==target){updateDiagnostic(target,name);saveDiagnostic();send(target.id,name,detail);}}
    private void send(String id,String name){ send(id,name,null); }
    private void send(String id,String name,JSONObject detail){
        if(destroyed)return;
        String suffix = detail == null ? "{}" : detail.toString();
        web.evaluateJavascript("window.HongguoNativePlayback&&window.HongguoNativePlayback.event("+JSONObject.quote(id)+","+JSONObject.quote(name)+","+suffix+")",null);
    }
    private boolean currentMediaMatches(Session target){
        if(player==null||target==null)return false;
        MediaItem item=player.getCurrentMediaItem();
        return item!=null&&mediaId(target).equals(item.mediaId);
    }
    private static String mediaId(Session target){
        return target.generation+"#"+target.candidate+"#"+target.decoderAttempt;
    }
    private void clearTimeout(){if(timeout!=null){handler.removeCallbacks(timeout);timeout=null;}}
    private void releasePlayer(){revokeRangeOwner();discardQueuedNext(true);clearTimeout();ExoPlayer old=player;player=null;playerHeaders=Collections.emptyMap();playerCompatibility=false;playerPcmAudio=false;playerLive=false;playerForceSoftwareHevc=false;playerHardwareHevc=false;if(old!=null){old.setVolume(0);if(surface!=null)old.clearVideoSurfaceView(surface);else old.clearVideoTextureView(texture);old.release();}}
    private void cancelStoppedRelease(){
        if(releaseStopped!=null){handler.removeCallbacks(releaseStopped);releaseStopped=null;}
    }
    private void saveNativePosition(Session target,ExoPlayer active){
        if(target==null||active==null||target.live||!target.firstFrame||!currentMediaMatches(target))return;
        target.position=Math.max(0,active.getCurrentPosition());
        // Send the final exact position before app.js saves its background checkpoint.
        web.evaluateJavascript("window.HongguoNativePlayback&&window.HongguoNativePlayback.progress("+JSONObject.quote(target.id)+","+target.position+","+Math.max(0,active.getDuration())+")",null);
    }
    public void onPause(){
        revokeRangeOwner();
        background=true;discardQueuedNext(true);clearTimeout();
        if(session!=null){session.clock.reset();saveNativePosition(session,player);}
        if(player!=null)player.pause();markInactive();
    }
    public void onStop(){
        stopped=true;cancelStoppedRelease();
        final Session target=session;final ExoPlayer active=player;
        if(active==null)return;
        if(target==null){releasePlayer();holder.setVisibility(View.GONE);return;}
        releaseStopped=()->{
            releaseStopped=null;
            if(!PlaybackMemoryPolicy.mayReleaseStopped(stopped&&background,destroyed,session==target&&player==active,queuedNext!=null))return;
            // Keep the existing end/transition policy intact. Only stable,
            // already presented VOD has a trustworthy position to rehydrate.
            if(target.live||!target.firstFrame||active.getPlaybackState()==Player.STATE_ENDED||
                    active.getPlaybackState()==Player.STATE_IDLE||!currentMediaMatches(target))return;
            saveNativePosition(target,active);
            requestedSpeed=active.getPlaybackParameters().speed;
            suspendedSession=target;
            releasePlayer();markInactive();
        };
        handler.postDelayed(releaseStopped,PlaybackMemoryPolicy.BACKGROUND_GRACE_MS);
    }
    public void onTrimMemory(int level){
        if(!PlaybackMemoryPolicy.trimSpeculation(level))return;
        // A requested or already crossed boundary belongs to the foreground
        // user, not speculative cache. discardQueuedNext fences races itself.
        if(queuedNext!=null&&!queuedNext.manualQueueAdvance)discardQueuedNext(true);
        if(session==null&&player!=null){releasePlayer();holder.setVisibility(View.GONE);}
    }
    public void onResume(){
        stopped=false;cancelStoppedRelease();background=false;
        Session suspended=suspendedSession;suspendedSession=null;
        if(suspended!=null&&session==suspended&&player==null){
            // Recreate the same JS load identity and seek checkpoint. A
            // background pause is not permission to start playing again.
            if(!preferences.edit().putBoolean("playback_active",Build.VERSION.SDK_INT<=23&&!suspended.live).commit()){fail(suspended,"settings",0);return;}
            holder.setVisibility(View.VISIBLE);
            startCandidate(suspended);
            if(!suspended.wantsPlay)markInactive();
            return;
        }
        if(session!=null&&player!=null&&session.wantsPlay){
        if(!preferences.edit().putBoolean("playback_active",Build.VERSION.SDK_INT<=23&&!session.live).commit()){fail(session,"settings",0);return;}
        player.play();if(!session.firstFrame){Session target=session;ExoPlayer active=player;timeout=()->{if(session==target&&player==active&&!target.firstFrame)retry(target,"first_frame_timeout",0);};handler.postDelayed(timeout,25000);}}}
    public void destroy(){destroyed=true;cancelStoppedRelease();suspendedSession=null;portraitBackdrop.close();handler.removeCallbacksAndMessages(null);releasePlayer();markInactive();session=null;holder.setVisibility(View.GONE);}
}
