(function (root) {
  'use strict';
  // A single speculative episode. No media is attached to a second player.
  function create(options) {
    var entry = null;
    var now = options.now || Date.now;
    var maxRetries = Math.min(3, Math.max(0, Math.floor(Number(options.maxRetries) || 0)));
    var retryDelay = Math.max(0, Number(options.retryDelayMs) || 3000);
    var retryWindow = Math.max(0, Number(options.retryWindowMs) || 0);
    var maxAge = Math.max(0, Number(options.maxAgeMs) || 0);
    var fullMaxAge = Math.max(0, Number(options.fullMaxAgeMs) || 0);
    var allowRecoveredTransient5xx = options.allowRecoveredTransient5xx === true;
    var fullFallbackAfterMissingEtagRetries = options.fullFallbackAfterMissingEtagRetries === true;
    var isRetryableError = options.isRetryableError || function (error) {
      return retryableError(error, allowRecoveredTransient5xx);
    };
    function maxAgeFor(candidate) { return strategyOf(candidate.info) === 'full' ? fullMaxAge : maxAge; }
    function stableThreshold(info) {
      var value = Number(info && info.prefetch_after_seconds);
      return isFinite(value) && value >= 0 ? value : 5;
    }
    function prefetchMode(value) {
      return value === 'full' ? 'full' : value === 'range' ? 'range' : '';
    }
    function strategyOf(value) {
      if (!value) return '';
      return prefetchMode(value.prefetch_mode || value.prefetchMode) || prefetchMode(value.mode);
    }
    function cancel(mode, pendingOnly) {
      var previous = entry;
      if (!previous) return false;
      if (mode && strategyOf(previous.info) !== prefetchMode(mode)) return false;
      if (pendingOnly && previous.state === 'ready') return false;
      entry = null;
      invalidate(previous);
      return true;
    }
    function cancelPending(mode) { return cancel(mode, true); }
    function invalidate(candidate) {
      if (!candidate) return;
      candidate.cancelled = true;
      if (candidate.request) candidate.request.abort();
      if (options.onInvalidate) try { options.onInvalidate(candidate.info); } catch (ignoredInvalidate) {}
    }
    function key(info) {
      return [info.series_id, info.vid, info.episode, info.quality || '', info.mode || '', strategyOf(info), info.codec_mode || 'default', info.content_type || '', info.generation, info.owner].join(':');
    }
    function current(candidate) {
      return !candidate.cancelled && (entry === candidate || candidate.claimed) && !(candidate.request && candidate.request.signal.aborted);
    }
    function maybe(info) {
      if (!info.active || !info.started || info.paused || info.ended || !isFinite(info.duration) ||
          !(info.duration > 0) || !isFinite(info.position) || info.position < 0 ||
          !isFinite(info.stable_seconds) || info.stable_seconds < stableThreshold(info)) return;
      var identity = key(info);
      if (entry && entry.key === identity) {
        if (entry.state === 'failed' && entry.pendingFullFallback && !entry.fullFallbackAttempted && now() >= entry.retryAt) {
          run(entry, true);
        } else if (entry.state === 'failed' && entry.attempts <= maxRetries && now() >= entry.retryAt &&
            (!retryWindow || now() - entry.timing.started_at < retryWindow)) {
          run(entry, false);
        } else if (entry.state === 'ready' && maxAgeFor(entry) && now() - entry.timing.ready_at >= maxAgeFor(entry) &&
            entry.attempts <= maxRetries && info.duration - info.position <= 30) {
          // A long episode may outlive the early prepared URL. Use the same
          // single extra-attempt budget to refresh near the end, while there is
          // still time to prepare it, rather than polling throughout playback.
          entry.timing.started_at = now();
          run(entry, false);
        }
        return;
      }
      cancel();
      var candidate = { key: identity, info: info, target: null, attempts: 0,
        missingStrongEtagFailures: 0, nonWeakEtagFailures: 0, weakEtagVid: '',
        pendingFullFallback: false, fullFallbackAttempted: false,
        timing: { started_at: now(), ready_at: 0 },
        request: typeof AbortController === 'function' ? new AbortController() : null };
      entry = candidate;
      run(candidate, false);
    }
    function run(candidate, allowFullOnMissingEtag) {
      if (candidate.state === 'ready' && options.onInvalidate)
        try { options.onInvalidate(candidate.info); } catch (ignoredInvalidate) {}
      if (allowFullOnMissingEtag) {
        candidate.pendingFullFallback = false;
        candidate.fullFallbackAttempted = true;
      }
      candidate.state = 'pending';
      candidate.attempts++;
      candidate.target = null;
      candidate.readyData = null;
      candidate.timing.ready_at = 0;
      candidate.promise = Promise.resolve().then(function () {
        if (!current(candidate)) return null;
        return options.lookup(candidate.info, candidate.request && candidate.request.signal);
      }).then(function (target) {
        var info = candidate.info;
        if (!current(candidate) || !target || !validVid(target.vid) || target.vid === info.vid || target.series_id !== info.series_id ||
            Number(target.episode) !== Number(info.episode) + 1 || (target.quality || '') !== (info.quality || '') ||
            (target.mode || '') !== (info.mode || '') || strategyOf(target) !== strategyOf(info) || !sameValue(target.owner, info.owner) ||
            candidate.expectedVid && candidate.expectedVid !== target.vid) return null;
        candidate.target = target;
        var prepareTarget = allowFullOnMissingEtag ? Object.assign({}, target, { full_on_missing_etag: true }) : target;
        return options.prepare(prepareTarget, candidate.request && candidate.request.signal);
      }).then(function (data) {
        if (!current(candidate)) return null;
        candidate.state = data && data.path ? 'ready' : 'unavailable';
        if (candidate.state === 'ready') {
          candidate.timing.ready_at = now();
          candidate.readyData = data;
          if (options.onReady && entry === candidate && !candidate.claimed)
            try { options.onReady(candidate.info, candidate.target, data, candidate.request && candidate.request.signal); } catch (ignoredReady) {}
        }
        return data;
      }).catch(function (error) {
        // Retry only on a later eligible playback tick, never while paused,
        // hidden, cancelled or already handed to foreground playback.
        var missingStrongEtag = !!(error && String(error.code || '').toUpperCase() === 'RANGE_WEAK_ETAG');
        if (missingStrongEtag) {
          var targetVid = candidate.target ? String(candidate.target.vid || '') : '';
          if (!candidate.weakEtagVid || candidate.weakEtagVid === targetVid) {
            candidate.weakEtagVid = targetVid;
            candidate.missingStrongEtagFailures++;
          } else {
            candidate.nonWeakEtagFailures++;
          }
        } else {
          candidate.nonWeakEtagFailures++;
        }
        if (current(candidate) && !candidate.claimed) {
          if (!allowFullOnMissingEtag && isRetryableError(error) && candidate.attempts <= maxRetries &&
              (!retryWindow || now() - candidate.timing.started_at + retryDelay < retryWindow)) {
            candidate.state = 'failed';
            candidate.retryAt = now() + retryDelay;
          } else if (!allowFullOnMissingEtag && fullFallbackAfterMissingEtagRetries && maxRetries > 0 &&
              strategyOf(candidate.info) === 'range' && !candidate.fullFallbackAttempted &&
              candidate.nonWeakEtagFailures === 0 && candidate.missingStrongEtagFailures === maxRetries + 1) {
            candidate.state = 'failed';
            candidate.pendingFullFallback = true;
            candidate.retryAt = now();
          } else {
            candidate.pendingFullFallback = false;
            candidate.state = 'unavailable';
          }
        }
        return null;
      });
    }
    function keepFor(seriesID, episode, quality, owner, mode, prefetchModeValue, codecModeValue, contentTypeValue) {
      if (entry && (entry.info.series_id !== seriesID || entry.info.episode + 1 !== episode ||
          (entry.info.quality || '') !== (quality || '') || entry.info.owner !== owner || (entry.info.mode || '') !== (mode || '') ||
          (entry.info.codec_mode || 'default') !== (codecModeValue || 'default') ||
          (entry.info.content_type || '') !== (contentTypeValue || '') ||
          strategyOf(entry.info) !== prefetchMode(prefetchModeValue || mode))) cancel();
    }
    function matches(candidate, target) {
      return !!(candidate && candidate.info.series_id === target.series_id && candidate.info.episode + 1 === target.episode &&
        (candidate.info.quality || '') === (target.quality || '') && candidate.info.owner === target.owner && (candidate.info.mode || '') === (target.mode || '') &&
        (candidate.info.codec_mode || 'default') === (target.codec_mode || 'default') &&
        (candidate.info.content_type || '') === (target.content_type || '') && strategyOf(candidate.info) === strategyOf(target) &&
        !(maxAgeFor(candidate) && candidate.state === 'ready' && now() - candidate.timing.ready_at >= maxAgeFor(candidate)) &&
        (!candidate.target || candidate.target.vid === target.vid));
    }
    // A read-only hint uses the same identity/expiry checks as the handoff.
    // Pending downloads must never qualify just because full mode is selected.
    function readyFor(target) { return !!(entry && entry.state === 'ready' && current(entry) && matches(entry, target)); }
    function readyDataFor(target) { return readyFor(target) ? entry.readyData : null; }
    function consume(target) {
      var previous = entry;
      if (!matches(previous, target)) { cancel(); return null; }
      // Keep an in-flight request alive across the natural episode switch. Its
      // only owner is now the foreground player, which can still cancel it.
      entry = null;
      previous.claimed = true;
      previous.expectedVid = target.vid;
      return { promise: previous.promise, timing: previous.timing, prefetchMode: strategyOf(previous.info), cancel: function () { invalidate(previous); } };
    }
    function peek() {
      if (!entry || entry.cancelled || !entry.target) return null;
      return { info: entry.info, target: entry.target, state: entry.state };
    }
    return { maybe: maybe, cancel: cancel, cancelPending: cancelPending, keepFor: keepFor, consume: consume, peek: peek, readyFor: readyFor, readyDataFor: readyDataFor };
  }
  function retryableError(error, allowRecoveredTransient5xx) {
    if (!error) return false;
    if (error.name === 'AbortError') return false;
    var status = Number(error.upstreamStatus || error.status);
    var code = String(error.code || '').toUpperCase();
    var recoveredTransient5xx = allowRecoveredTransient5xx === true && error.recoveryComplete === true &&
      code === 'VIDEO_MODEL_HTTP' && [500, 502, 503, 504].indexOf(status) >= 0;
    if (error.retryAfter || status === 429 || error.recoveryComplete && !recoveredTransient5xx) return false;
    if (error.retryable === false) return false;
    if (error.retryable === true) return true;
    var message = String(error.message || error);
    if (/AUTH|LOGIN|PERMISSION|FORBIDDEN|UNAUTHORIZED|LOCKED|ACCESS|REJECTED|INVALID|MISSING|NO[_ -]?QUALITY|PARAMETER|EPISODE[_ -]?LIMIT/.test(code) ||
        /权限|无权|未授权|未登录|登录后|会员|付费|锁定|已锁|不可访问|暂不可播|暂不支持|超出可观看|试看结束|unauthorized|forbidden|locked|permission|access denied|login required|member only|paid episode|拒绝了播放请求|没有可播放清晰度|未返回.*(?:视频|片源)/i.test(message)) return false;
    if (status >= 400 && status < 500) return status === 408 || status === 425 || status === 429;
    if (code === 'VIDEO_MODEL_HTTP') return [408, 425, 429, 500, 502, 503, 504].indexOf(status) >= 0;
    if (/^(?:RANGE_UNAVAILABLE|RANGE_WEAK_ETAG|RANGE_TIMEOUT|VIDEO_MODEL_EMPTY|UPSTREAM_TIMEOUT|ETIMEDOUT|ESOCKETTIMEDOUT|ECONNRESET|ECONNREFUSED|EPIPE|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ENETDOWN)$/.test(code)) return true;
    return !status && (error.name === 'TypeError' || /timed? ?out|network|temporar|offline|failed to fetch/i.test(message));
  }
  function validVid(value) {
    return /^[0-9]{1,32}$/.test(String(value || ''));
  }
  function sameValue(left, right) {
    if (left == null || right == null) return left == null && right == null;
    return String(left) === String(right);
  }
  function supportsFullEpisodePrefetch(platform) {
    return platform === 'android' || platform === 'desktop';
  }
  function normalizePrefetchMode(value) {
    return value === 'full' ? 'full' : 'range';
  }
  function prefetchThreshold(mode, engine) {
    if (normalizePrefetchMode(mode) === 'full') return engine === 'mpv' ? 12 : 10;
    return engine === 'mpv' ? 1 : 5;
  }
  function prepareParams(target) {
    target = target || {};
    var mode = normalizePrefetchMode(target.prefetch_mode || target.prefetchMode || target.mode);
    var params = { series_id: target.series_id || '', vid: target.vid || '', quality: target.quality || '', fallback: '1', prefetch: '1' };
    params.codec_mode = target.codec_mode || target.codecMode || 'default';
    if (/^[0-9]{1,16}$/.test(String(target.content_type || ''))) params.content_type = String(target.content_type);
    if (mode !== 'full') {
      params.mode = 'range';
      if (target.full_on_missing_etag === true || target.full_on_missing_etag === '1') params.full_on_missing_etag = '1';
    }
    return params;
  }
  function nextPrefetchEpisode(detail, currentEpisode) {
    var videos = detail && detail.vid_list || [];
    var episodes = detail && detail.episodes || [];
    var current = Number(currentEpisode);
    if (!isFinite(current) || current < 1 || Math.floor(current) !== current) return null;
    var index = current;
    if (index >= videos.length) return null;
    var episode = episodes[index];
    // `locked_inferred` is produced from accessible_episode_cnt. That field
    // is useful for the episode picker but is not a reliable playability
    // decision, so let play/info make the final decision for prefetching.
    if (episode && episode.locked === true && episode.locked_inferred !== true) return null;
    var vid = episode && episode.video_id || videos[index];
    if (!validVid(vid)) return null;
    return { episode: index + 1, vid: String(vid) };
  }
  // Keep the old bounded-list helper for older shells/tests. New playback
  // code deliberately uses nextPrefetchEpisode and never skips an episode.
  function nextUnlockedEpisodes(detail, currentEpisode, maximum) {
    var videos = detail && detail.vid_list || [];
    var episodes = detail && detail.episodes || [];
    var accessible = Number(detail && detail.accessible_episode_cnt) || 0;
    var limit = Math.min(4, Math.max(0, Number(maximum) || 4));
    var result = [];
    for (var index = Math.max(0, Number(currentEpisode) || 0); index < videos.length && result.length < limit; index++) {
      var episode = episodes[index];
      if ((episode && episode.locked === true) || (!episode && accessible > 0 && index >= accessible)) continue;
      var vid = episode && episode.video_id || videos[index];
      if (!validVid(vid)) continue;
      result.push({ episode: index + 1, vid: String(vid) });
    }
    return result;
  }
  root.HongguoEpisodePrefetch = { create: create, nextUnlockedEpisodes: nextUnlockedEpisodes, nextPrefetchEpisode: nextPrefetchEpisode, retryableError: retryableError,
    supportsFullEpisodePrefetch: supportsFullEpisodePrefetch, normalizePrefetchMode: normalizePrefetchMode, prefetchThreshold: prefetchThreshold, prepareParams: prepareParams };
  if (typeof module === 'object' && module.exports) module.exports = root.HongguoEpisodePrefetch;
})(typeof window !== 'undefined' ? window : globalThis);
