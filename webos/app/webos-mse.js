/* Adapted from Nightskycv, hongguo-tv-releases #392 (LG C4 tested).
 * Hongguo webOS Single-<video> MSE Gapless Episode Engine
 * Eliminates the 1.2s-2.0s LG webOS Starfish hardware decoder teardown/rebuild pause between cached episodes:
 *   - Keeps ONE <video id="hero-video"> + ONE MediaSource + ONE SourceBuffer alive across consecutive episodes
 *   - Appends the next cached episode's lossless fMP4 right onto the SourceBuffer tail (~8s before episode end)
 *   - At the exact episode boundary (0ms frame gap), triggers a zero-rebuild handoff to native app.js so
 *     episode title, badge, progress bar, watch history, cloud sync, danmaku & episode picker all stay 100% in sync!
 *   - Automatically falls back to native <video src> on unsupported codec, playbackRate != 1, or any error.
 */
(function () {
  "use strict";

  var LS_MSE = "hg_webos_mse_seamless"; // "1" (default) | "0"

  function isMseEnabled() {
    try {
      if (window.localStorage.getItem(LS_MSE) === "0") return false;
    } catch (e) {}
    return typeof window.MediaSource === "function" && typeof window.URL !== "undefined" && typeof window.URL.createObjectURL === "function";
  }

  function setMseEnabled(on) {
    try {
      window.localStorage.setItem(LS_MSE, on ? "1" : "0");
    } catch (e) {}
    if (!on) {
      var segment = getViewSeg();
      if (segment && state.active) fallbackToNativeSrc(segment.path, "", "disabled");
      else teardown("disabled");
    }
    notifyStatusChange();
  }

  function normalizeMediaPath(raw) {
    if (typeof raw !== "string") return "";
    var path = window.HongguoWebOS.mediaPath(raw);
    var m = path.match(/^\/minireel-proxy\/media\/([a-f0-9]{24})\.mp4$/);
    return m ? m[0] : "";
  }

  function extractToken(raw) {
    var p = normalizeMediaPath(raw);
    if (!p) return "";
    var m = p.match(/([a-f0-9]{24})\.mp4$/);
    return m ? m[1] : "";
  }

  function clamp(v, lo, hi) {
    if (!isFinite(v)) return lo;
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
  }

  /* ======================== Engine State ======================== */

  var state = {
    active: false,
    opening: false,
    sessionId: 0,
    mediaSource: null,
    sourceBuffer: null,
    blobUrl: "",
    mime: "",
    codecKey: "",
    segments: [], // [{ path, token, episode, vid, seriesId, start, end, duration }]
    activeIdx: -1,
    handoff: null, // { fromIdx, toIdx, targetPath, timer }
    suppressLoadUntil: 0,
    nextFetchToken: "",
    endOfStreamCalled: false,
    evictTimer: null,
    pollTimer: null,
    opChain: Promise.resolve(),
    failedTokens: Object.create(null),
    statusText: ""
  };

  var videoEl = null;
  var hooksInstalled = false;
  var nativeDesc = {
    src: null,
    currentTime: null,
    duration: null,
    setAttribute: null,
    removeAttribute: null,
    load: null,
    pause: null,
    play: null
  };

  var helperBridge = {
    isFullCachedPath: null,
    getNextCachedInfo: null,
    getCurrentSeriesInfo: null,
    onStatusChange: null, onBoundary: null
  };

  function notifyStatusChange() {
    if (typeof helperBridge.onStatusChange === "function") {
      try {
        helperBridge.onStatusChange(state.statusText);
      } catch (e) {}
    }
  }

  function getViewSeg() {
    if (!state.active || !state.segments.length) return null;
    // During handoff (between synthetic 'ended' and app.js setting I.src = nextPath),
    // report the finishing segment so app.js Hc(true, true) records 100% accurate completion of prev episode!
    if (state.handoff && state.segments[state.handoff.fromIdx]) {
      return state.segments[state.handoff.fromIdx];
    }
    return state.segments[state.activeIdx] || null;
  }

  function getRawCurrentTime() {
    if (!videoEl || !nativeDesc.currentTime || !nativeDesc.currentTime.get) return 0;
    try {
      return Number(nativeDesc.currentTime.get.call(videoEl)) || 0;
    } catch (e) {
      return 0;
    }
  }

  function setRawCurrentTime(v) {
    if (!videoEl || !nativeDesc.currentTime || !nativeDesc.currentTime.set) return;
    try {
      nativeDesc.currentTime.set.call(videoEl, v);
    } catch (e) {}
  }

  function getRawDuration() {
    if (!videoEl || !nativeDesc.duration || !nativeDesc.duration.get) return NaN;
    try {
      return Number(nativeDesc.duration.get.call(videoEl));
    } catch (e) {
      return NaN;
    }
  }

  function setRawSrc(val) {
    if (!videoEl) return;
    if (nativeDesc.src && nativeDesc.src.set) {
      nativeDesc.src.set.call(videoEl, val);
    } else if (nativeDesc.setAttribute) {
      nativeDesc.setAttribute.call(videoEl, "src", val);
    }
  }

  function getRawSrc() {
    if (!videoEl) return "";
    if (nativeDesc.src && nativeDesc.src.get) {
      return String(nativeDesc.src.get.call(videoEl) || "");
    }
    return String(videoEl.getAttribute("src") || "");
  }

  function clearHandoff() {
    if (state.handoff && state.handoff.timer) {
      window.clearTimeout(state.handoff.timer);
    }
    state.handoff = null;
  }

  function teardown(reason) {
    state.sessionId += 1;
    if (state.fetchAbort) state.fetchAbort.abort();
    state.fetchAbort = null;
    clearHandoff();
    if (state.evictTimer) {
      window.clearTimeout(state.evictTimer);
      state.evictTimer = null;
    }
    if (state.pollTimer) {
      window.clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
    var oldUrl = state.blobUrl;
    var oldMs = state.mediaSource;
    state.active = false;
    state.opening = false;
    state.mediaSource = null;
    state.sourceBuffer = null;
    state.blobUrl = "";
    state.mime = "";
    state.codecKey = "";
    state.segments = [];
    state.activeIdx = -1;
    state.suppressLoadUntil = 0;
    state.nextFetchToken = "";
    state.endOfStreamCalled = false;
    state.opChain = Promise.resolve();
    if (reason === "disabled" || reason === "reset") {
      state.statusText = "";
    }
    try {
      if (oldMs && oldMs.readyState === "open") {
        oldMs.endOfStream();
      }
    } catch (e) {}
    if (oldUrl) {
      try {
        window.URL.revokeObjectURL(oldUrl);
      } catch (e) {}
    }
    notifyStatusChange();
  }

  function fallbackToNativeSrc(mediaPath, token, reason) {
    if (token) { if (Object.keys(state.failedTokens).length >= 32) state.failedTokens = Object.create(null); state.failedTokens[token] = Date.now(); }
    var segment = getViewSeg(), position = segment ? Math.max(0, getRawCurrentTime() - segment.start) : 0;
    teardown(reason || "fallback");
    if (!videoEl || !mediaPath) return;
    try {
      setRawSrc(mediaPath);
      if (nativeDesc.load) nativeDesc.load.call(videoEl);
      if (position > 0) videoEl.addEventListener("loadedmetadata", function () { if (normalizeMediaPath(getRawSrc()) === mediaPath) setRawCurrentTime(position); }, { once: true });
      if (nativeDesc.play && state.wantsPlay) {
        var p = nativeDesc.play.call(videoEl);
        if (p && typeof p.catch === "function") p.catch(function () {});
      }
    } catch (e) {}
  }

  /* ======================== Fetch fMP4 from Local Service ======================== */

  function fetchFmp4(token) {
    var abort = typeof AbortController === "function" ? new AbortController() : null;
    state.fetchAbort = abort;
    return window
      .fetch("/api/v1/player/fmp4?media=" + encodeURIComponent("/minireel-proxy/media/" + token + ".mp4"), abort ? { cache: "no-store", signal: abort.signal } : { cache: "no-store" })
      .then(function (resp) {
        if (!resp || !resp.ok) {
          throw new Error("FMP4_HTTP_" + (resp ? resp.status : 0));
        }
        var mime = resp.headers.get("X-Hongguo-Mime") || "";
        var dur = parseFloat(resp.headers.get("X-Hongguo-Duration") || "0") || 0;
        var w = parseInt(resp.headers.get("X-Hongguo-Width") || "0", 10) || 0;
        var h = parseInt(resp.headers.get("X-Hongguo-Height") || "0", 10) || 0;
        var codecKey = resp.headers.get("X-Hongguo-Codec-Key") || "";
        return resp.arrayBuffer().then(function (buf) {
          return {
            token: token,
            buffer: buf,
            mime: mime,
            duration: dur,
            width: w,
            height: h,
            codecKey: codecKey
          };
        });
      });
  }

  /* ======================== Serialized SourceBuffer Operations ======================== */

  function queueSbOp(sid, fn) {
    var operation = state.opChain
      .then(function () {
        if (sid !== state.sessionId || !state.sourceBuffer || !state.mediaSource) return null;
        return fn(state.sourceBuffer, state.mediaSource);
      });
    state.opChain = operation.catch(function () {});
    return operation;
  }

  function waitUpdateEnd(sb) {
    return new Promise(function (resolve, reject) {
      if (!sb) return reject(new Error("NO_SB"));
      function onEnd() {
        cleanup();
        resolve();
      }
      function onErr() {
        cleanup();
        reject(new Error("SB_ERROR"));
      }
      function onAbort() {
        cleanup();
        reject(new Error("SB_ABORT"));
      }
      var timer = window.setTimeout(onErr, 10000);
      function cleanup() {
        window.clearTimeout(timer);
        sb.removeEventListener("updateend", onEnd);
        sb.removeEventListener("error", onErr);
        sb.removeEventListener("abort", onAbort);
      }
      sb.addEventListener("updateend", onEnd);
      sb.addEventListener("error", onErr);
      sb.addEventListener("abort", onAbort);
    });
  }

  function appendSegmentInternal(sid, fmp4Data, meta, timestampOffset) {
    return queueSbOp(sid, function (sb, ms) {
      if (sid !== state.sessionId || ms.readyState !== "open") return null;
      if (sb.updating) {
        throw new Error("SourceBuffer busy");
      }
      var prevEnd = sb.buffered.length ? sb.buffered.end(sb.buffered.length - 1) : 0;
      var offset = typeof timestampOffset === "number" ? timestampOffset : prevEnd;
      sb.timestampOffset = offset;
      sb.appendBuffer(fmp4Data.buffer);
      return waitUpdateEnd(sb).then(function () {
        if (sid !== state.sessionId) return null;
        var newEnd = sb.buffered.length ? sb.buffered.end(sb.buffered.length - 1) : offset + fmp4Data.duration;
        var dur = Math.max(0.5, newEnd - offset);
        var seg = {
          path: meta.path,
          token: meta.token,
          episode: meta.episode || 0,
          vid: meta.vid || "",
          seriesId: meta.seriesId || "",
          start: offset,
          end: newEnd,
          duration: dur
        };
        state.segments.push(seg);
        return seg;
      });
    });
  }

  function scheduleOldBufferEviction(sid, keepBeforeSec) {
    if (state.evictTimer) window.clearTimeout(state.evictTimer);
    if (!isFinite(keepBeforeSec) || keepBeforeSec <= 1.0) return;
    state.evictTimer = window.setTimeout(function () {
      state.evictTimer = null;
      if (sid !== state.sessionId || !state.active) return;
      queueSbOp(sid, function (sb, ms) {
        if (sid !== state.sessionId || ms.readyState !== "open" || sb.updating) return null;
        if (!sb.buffered.length) return null;
        var bufStart = sb.buffered.start(0);
        var removeEnd = Math.min(keepBeforeSec - 0.5, getRawCurrentTime() - 1.5);
        if (removeEnd > bufStart + 0.5) {
          sb.remove(bufStart, removeEnd);
          return waitUpdateEnd(sb);
        }
        return null;
      }).catch(function () {});
    }, 1800);
  }

  /* ======================== Start MSE Session for a Local Full MP4 ======================== */

  function startMseSession(mediaPath, token) {
    if (!videoEl || !isMseEnabled() || state.failedTokens[token]) {
      return false;
    }
    if (videoEl.playbackRate && Math.abs(videoEl.playbackRate - 1) > 0.01) {
      return false;
    }

    teardown("new_session");
    var sid = state.sessionId;
    state.opening = true;
    state.active = true;

    var curInfo =
      typeof helperBridge.getCurrentSeriesInfo === "function" ? helperBridge.getCurrentSeriesInfo() : null;

    var initialMeta = {
      path: mediaPath,
      token: token,
      episode: (curInfo && curInfo.episode) || 0,
      vid: (curInfo && curInfo.vid) || "",
      seriesId: (curInfo && curInfo.series_id) || ""
    };

    // Reserve a provisional segment immediately so sameMediaSource matches during async open
    state.segments = [
      {
        path: mediaPath,
        token: token,
        episode: initialMeta.episode,
        vid: initialMeta.vid,
        seriesId: initialMeta.seriesId,
        start: 0,
        end: 0,
        duration: NaN
      }
    ];
    state.activeIdx = 0;

    var ms = new window.MediaSource();
    var blobUrl = window.URL.createObjectURL(ms);
    state.mediaSource = ms;
    state.blobUrl = blobUrl;

    var sourceOpenPromise = new Promise(function (resolve, reject) {
      var timer = window.setTimeout(function () {
        reject(new Error("SOURCEOPEN_TIMEOUT"));
      }, 3000);
      ms.addEventListener(
        "sourceopen",
        function () {
          window.clearTimeout(timer);
          resolve();
        },
        { once: true }
      );
    });

    setRawSrc(blobUrl);
    window.HongguoWebOS.trackMseSource(videoEl, mediaPath);
    if (nativeDesc.load) {
      try {
        nativeDesc.load.call(videoEl);
      } catch (e) {}
    }

    Promise.all([sourceOpenPromise, fetchFmp4(token)])
      .then(function (pair) {
        if (sid !== state.sessionId || !state.active) return;
        var fmp4 = pair[1];
        if (!fmp4 || !fmp4.mime || !window.MediaSource.isTypeSupported(fmp4.mime)) {
          throw new Error("UNSUPPORTED_MIME:" + (fmp4 && fmp4.mime));
        }
        if (ms.readyState !== "open") {
          throw new Error("MS_NOT_OPEN");
        }
        var sb = ms.addSourceBuffer(fmp4.mime);
        state.sourceBuffer = sb;
        state.mime = fmp4.mime;
        state.codecKey = fmp4.codecKey;
        state.segments = [];
        state.activeIdx = -1;

        return appendSegmentInternal(sid, fmp4, initialMeta, 0).then(function (seg) {
          if (sid !== state.sessionId || !seg) return;
          state.activeIdx = 0;
          state.opening = false;
          state.statusText = "MSE 无缝引擎运行中";
          notifyStatusChange();
          startMonitorLoop(sid);
          if (nativeDesc.play && videoEl && state.wantsPlay) {
            var p = nativeDesc.play.call(videoEl);
            if (p && typeof p.catch === "function") p.catch(function () {});
          }
        });
      })
      .catch(function () {
        if (sid !== state.sessionId) return;
        fallbackToNativeSrc(mediaPath, token, "open_failed");
      });

    return true;
  }

  /* ======================== Seamless Next-Episode Append & Boundary Crossing ======================== */

  function maybeAppendNextEpisode(sid) {
    if (sid !== state.sessionId || !state.active || state.opening || state.handoff || videoEl.paused) return;
    if (!state.mediaSource || state.mediaSource.readyState !== "open" || !state.sourceBuffer) return;
    if (state.activeIdx < 0 || state.activeIdx >= state.segments.length) return;
    // Already have a next segment buffered ahead!
    if (state.activeIdx + 1 < state.segments.length) return;

    var activeSeg = state.segments[state.activeIdx];
    var rawTime = getRawCurrentTime();
    var left = activeSeg.end - rawTime;
    if (!isFinite(left) || left > 10.0) return;

    var nextInfo =
      typeof helperBridge.getNextCachedInfo === "function" ? helperBridge.getNextCachedInfo() : null;
    if (!nextInfo || !nextInfo.path) return;

    var nextPath = normalizeMediaPath(nextInfo.path);
    var nextToken = extractToken(nextPath);
    if (!nextToken || nextToken === activeSeg.token || state.failedTokens[nextToken]) return;
    if (state.nextFetchToken === nextToken) return;
    state.nextFetchToken = nextToken;

    fetchFmp4(nextToken)
      .then(function (fmp4) {
        if (sid !== state.sessionId || !state.active || !state.mediaSource || state.mediaSource.readyState !== "open") {
          return;
        }
        // Strict codec family check so SourceBuffer never chokes on H.264 <-> HEVC switch
        if (!fmp4 || !fmp4.codecKey || fmp4.codecKey !== state.codecKey) {
          state.statusText = "下集编码不同，自动走标准切集";
          notifyStatusChange();
          return;
        }
        return appendSegmentInternal(sid, fmp4, {
          path: nextPath,
          token: nextToken,
          episode: nextInfo.episode || (activeSeg.episode ? activeSeg.episode + 1 : 0),
          vid: nextInfo.vid || "",
          seriesId: nextInfo.series_id || activeSeg.seriesId || ""
        }).then(function (seg) {
          if (sid !== state.sessionId || !seg) return;
          state.statusText = seg.episode
            ? "已连续缓冲第 " + seg.episode + " 集"
            : "下一集已连续缓冲";
          notifyStatusChange();
        });
      })
      .catch(function () {
        if (sid === state.sessionId && state.nextFetchToken === nextToken) {
          state.nextFetchToken = "";
          if (Object.keys(state.failedTokens).length >= 32) state.failedTokens = Object.create(null);
          state.failedTokens[nextToken] = Date.now();
        }
      });
  }

  function beginSeamlessHandoff(sid, fromIdx, toIdx) {
    if (sid !== state.sessionId || state.handoff || !videoEl) return;
    var nextSeg = state.segments[toIdx];
    if (!nextSeg) return;

    var ho = {
      fromIdx: fromIdx,
      toIdx: toIdx,
      targetPath: nextSeg.path,
      timer: window.setTimeout(function () {
        // If app.js did not proceed to nextSeg (e.g. locked episode, series end, user navigated away),
        // cleanly release MSE so native flow takes over cleanly.
        if (state.handoff === ho) {
          clearHandoff();
          if (videoEl && nativeDesc.pause) {
            try {
              nativeDesc.pause.call(videoEl);
            } catch (e) {}
          }
          teardown("handoff_timeout");
        }
      }, 900)
    };
    state.handoff = ho;

    // Trigger native app.js 'ended' handler so app.js records prev episode completion, updates qi/title/episodes/danmaku/comments,
    // and requests I.src = nextSeg.path which we seamlessly complete in 0ms without resetting the decoder!
    try {
      videoEl.dispatchEvent(new Event("ended"));
    } catch (e) {
      clearHandoff();
    }
  }

  function completeSeamlessHandoff(mediaPath) {
    var ho = state.handoff;
    if (!ho || ho.targetPath !== mediaPath) return false;
    var sid = state.sessionId;
    var toIdx = ho.toIdx;
    var nextSeg = state.segments[toIdx];
    clearHandoff();

    state.segments = state.segments.slice(toIdx);
    state.activeIdx = 0;
    window.HongguoWebOS.trackMseSource(videoEl, mediaPath);
    state.nextFetchToken = "";
    state.suppressLoadUntil = Date.now() + 180;
    state.statusText = nextSeg && nextSeg.episode ? "已连续切至第 " + nextSeg.episode + " 集" : "MSE 无缝引擎运行中";
    notifyStatusChange();

    // Free old episode bytes from SourceBuffer to keep LG C4 TV RAM flat
    if (nextSeg && nextSeg.start > 1.0) {
      scheduleOldBufferEviction(sid, nextSeg.start);
    }

    // Notify app.js presentation state machine that the new episode is immediately ready & playing (0ms reveal!)
    window.setTimeout(function () {
      if (sid !== state.sessionId || !videoEl || !state.active) return;
      try {
        videoEl.dispatchEvent(new Event("loadeddata"));
        videoEl.dispatchEvent(new Event("canplay"));
        videoEl.dispatchEvent(new Event("playing"));
        videoEl.dispatchEvent(new Event("timeupdate"));
      } catch (e) {}
    }, 0);

    return true;
  }

  function tickMonitor(sid) {
    if (sid !== state.sessionId || !state.active || state.opening || !videoEl) return;

    // If user changed playback speed away from 1.0x, yield to native webos-audio pipeline cleanly
    if (videoEl.playbackRate && Math.abs(videoEl.playbackRate - 1) > 0.01) {
      var curSeg0 = state.segments[state.activeIdx];
      var curLocalTime = Math.max(0, getRawCurrentTime() - (curSeg0 ? curSeg0.start : 0));
      var curPath = curSeg0 ? curSeg0.path : "";
      teardown("speed_change");
      if (curPath) {
        setRawSrc(curPath);
        if (nativeDesc.load) nativeDesc.load.call(videoEl);
        setRawCurrentTime(curLocalTime);
        if (nativeDesc.play) {
          var p = nativeDesc.play.call(videoEl);
          if (p && typeof p.catch === "function") p.catch(function () {});
        }
      }
      return;
    }

    maybeAppendNextEpisode(sid);

    if (state.handoff || state.activeIdx < 0 || state.activeIdx >= state.segments.length) return;
    var activeSeg = state.segments[state.activeIdx];
    var rawTime = getRawCurrentTime();

    // Case 1: Next segment is already appended -> cross seamlessly with 0ms frame gap!
    if (state.activeIdx + 1 < state.segments.length) {
      var nextSeg = state.segments[state.activeIdx + 1];
      if (rawTime >= nextSeg.start) {
        if (helperBridge.onBoundary && helperBridge.onBoundary(nextSeg, activeSeg, function () {
          state.segments = state.segments.slice(state.activeIdx + 1);
          state.activeIdx = 0; state.nextFetchToken = "";
          window.HongguoWebOS.trackMseSource(videoEl, nextSeg.path);
          scheduleOldBufferEviction(sid, nextSeg.start);
        })) {
          state.statusText = "MSE 连续播放";
          notifyStatusChange();
          videoEl.dispatchEvent(new Event("playing"));
          return;
        }
        beginSeamlessHandoff(sid, state.activeIdx, state.activeIdx + 1);
      }
      return;
    }

    // Case 2: No next segment buffered (last episode, locked, or codec mismatch) -> end stream cleanly so native 'ended' fires!
    if (
      !state.endOfStreamCalled &&
      activeSeg.end > 0 &&
      rawTime >= activeSeg.end - 0.14 &&
      state.mediaSource &&
      state.mediaSource.readyState === "open" &&
      state.sourceBuffer &&
      !state.sourceBuffer.updating
    ) {
      state.endOfStreamCalled = true;
      try {
        state.mediaSource.endOfStream();
      } catch (e) {}
    }
  }

  function startMonitorLoop(sid) {
    if (state.pollTimer) window.clearInterval(state.pollTimer);
    state.pollTimer = window.setInterval(function () {
      tickMonitor(sid);
    }, 80);
  }

  /* ======================== Hook #hero-video & sameMediaSource ======================== */

  function wrapSameMediaSource() {
    if (!window.HongguoWebOS || window.HongguoWebOS.__hgMseSameSrcWrapped) return;
    window.HongguoWebOS.__hgMseSameSrcWrapped = true;
    var origSame = window.HongguoWebOS.sameMediaSource;
    window.HongguoWebOS.sameMediaSource = function (a, b) {
      if (typeof origSame === "function" && origSame(a, b)) return true;
      if (state.active && state.blobUrl) {
        var sa = String(a || "");
        var sb = String(b || "");
        var other = sa === state.blobUrl ? sb : sb === state.blobUrl ? sa : "";
        if (other) {
          var np = normalizeMediaPath(other);
          if (np) {
            var cur = state.segments[state.activeIdx];
            if (cur && cur.path === np) return true;
            if (state.handoff && state.handoff.targetPath === np) return true;
          }
        }
      }
      return false;
    };
  }

  function handleVideoSrcAssign(rawValue) {
    var val = String(rawValue == null ? "" : rawValue);
    var normPath = normalizeMediaPath(val);

    // 1) Seamless 0ms handoff match!
    if (state.active && state.handoff && normPath && normPath === state.handoff.targetPath) {
      completeSeamlessHandoff(normPath);
      return;
    }

    // 2) New local full-cached MP4 -> launch MSE session if enabled & cached
    if (
      normPath &&
      isMseEnabled() &&
      typeof helperBridge.isFullCachedPath === "function" &&
      helperBridge.isFullCachedPath(normPath)
    ) {
      var token = extractToken(normPath);
      if (token && startMseSession(normPath, token)) {
        return;
      }
    }

    // 3) Otherwise cleanly exit MSE and let native player handle it
    if (state.active) {
      teardown("native_src");
    }
    setRawSrc(val);
  }

  function installVideoHooks() {
    if (hooksInstalled) return true;
    var v = document.getElementById("hero-video");
    if (!v) return false;
    videoEl = v;
    hooksInstalled = true;

    wrapSameMediaSource();

    var proto = window.HTMLMediaElement && window.HTMLMediaElement.prototype;
    if (!proto) { hooksInstalled = false; return false; }

    nativeDesc.src = Object.getOwnPropertyDescriptor(proto, "src");
    nativeDesc.currentTime = Object.getOwnPropertyDescriptor(proto, "currentTime");
    nativeDesc.duration = Object.getOwnPropertyDescriptor(proto, "duration");
    nativeDesc.setAttribute = proto.setAttribute;
    nativeDesc.removeAttribute = proto.removeAttribute;
    nativeDesc.load = proto.load;
    nativeDesc.pause = proto.pause;
    nativeDesc.play = proto.play;

    try {
      Object.defineProperty(v, "src", {
        configurable: true,
        enumerable: true,
        get: function () {
          return getRawSrc();
        },
        set: function (val) {
          handleVideoSrcAssign(val);
        }
      });

      Object.defineProperty(v, "currentTime", {
        configurable: true,
        enumerable: true,
        get: function () {
          var seg = getViewSeg();
          if (!seg || !isFinite(seg.duration)) return getRawCurrentTime();
          if (state.handoff) return seg.duration;
          return clamp(getRawCurrentTime() - seg.start, 0, seg.duration);
        },
        set: function (val) {
          var seg = getViewSeg();
          if (!seg || !isFinite(seg.duration)) {
            setRawCurrentTime(val);
            return;
          }
          var target = seg.start + clamp(Number(val) || 0, 0, Math.max(0, seg.duration - 0.15));
          setRawCurrentTime(target);
        }
      });

      Object.defineProperty(v, "duration", {
        configurable: true,
        enumerable: true,
        get: function () {
          var seg = getViewSeg();
          if (!seg || !isFinite(seg.duration)) return getRawDuration();
          return seg.duration;
        }
      });
    } catch (e) {}

    v.setAttribute = function (name, value) {
      if (String(name || "").toLowerCase() === "src") {
        handleVideoSrcAssign(value);
        return;
      }
      return nativeDesc.setAttribute.call(this, name, value);
    };

    v.removeAttribute = function (name) {
      if (String(name || "").toLowerCase() === "src") {
        if (state.active && state.handoff) {
          // Suppress redundant teardown during 0ms seamless handoff!
          return;
        }
        if (state.active) teardown("remove_src");
      }
      return nativeDesc.removeAttribute.call(this, name);
    };

    v.load = function () {
      if (state.active && (state.handoff || Date.now() < state.suppressLoadUntil || state.opening)) {
        return;
      }
      return nativeDesc.load.call(this);
    };

    v.pause = function () {
      state.wantsPlay = false;
      if (state.active && state.handoff) {
        return;
      }
      return nativeDesc.pause.call(this);
    };

    v.play = function () {
      state.wantsPlay = true;
      if (state.active && (state.opening || state.handoff || Date.now() < state.suppressLoadUntil)) {
        if (state.opening || !v.paused) return Promise.resolve();
      }
      return nativeDesc.play.call(this);
    };

    // If MSE playback ever raises a media error, immediately fall back to native <video src>
    window.addEventListener(
      "error",
      function (ev) {
        if (!ev || ev.target !== v || !state.active) return;
        if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
        var seg = state.segments[state.activeIdx];
        if (seg && seg.path) {
          fallbackToNativeSrc(seg.path, seg.token, "video_error");
        } else {
          teardown("video_error");
        }
      },
      true
    );

    v.addEventListener("timeupdate", function () {
      if (state.active) tickMonitor(state.sessionId);
    });

    return true;
  }

  window.HongguoWebOSMSE = {
    configure: function (opts) {
      opts = opts || {};
      if (typeof opts.isFullCachedPath === "function") helperBridge.isFullCachedPath = opts.isFullCachedPath;
      if (typeof opts.getNextCachedInfo === "function") helperBridge.getNextCachedInfo = opts.getNextCachedInfo;
      if (typeof opts.getCurrentSeriesInfo === "function") helperBridge.getCurrentSeriesInfo = opts.getCurrentSeriesInfo;
      if (typeof opts.onBoundary === "function") helperBridge.onBoundary = opts.onBoundary;
      if (typeof opts.onStatusChange === "function") helperBridge.onStatusChange = opts.onStatusChange;
      installVideoHooks();
    },
    canHandoff: function (path) { return !!(state.active && state.handoff && state.handoff.targetPath === path); },
    ensureHooks: installVideoHooks,
    isEnabled: isMseEnabled,
    isBufferTimelineActive: function () { return state.active; },
    bufferedEpisodeEnd: function () {
      // A raw MSE TimeRanges can include both adjacent episodes. Convert only
      // the continuous range covering the real current time to local episode time.
      var seg = getViewSeg();
      if (!state.active || state.handoff || !seg || !videoEl || !isFinite(seg.duration)) return null;
      var position = getRawCurrentTime();
      try {
        var ranges = videoEl.buffered;
        for (var i = 0; i < Math.min(ranges.length, 128); i++) {
          var start = ranges.start(i), end = ranges.end(i);
          if (start <= position && end > position) return Math.min(seg.duration, Math.max(0, end - seg.start));
        }
      } catch (e) {}
      return null;
    },
    setEnabled: setMseEnabled,
    teardown: teardown,
    getStatusText: function () {
      return state.statusText;
    },
    getDebugState: function () {
      return {
        active: state.active,
        opening: state.opening,
        activeIdx: state.activeIdx,
        segmentCount: state.segments.length,
        handoff: Boolean(state.handoff),
        mime: state.mime,
        codecKey: state.codecKey,
        statusText: state.statusText
      };
    }
  };
})();
