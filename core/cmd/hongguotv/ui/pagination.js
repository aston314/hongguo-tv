(function (root) {
  'use strict';
  function text(key, fallback, params) {
    return root.HongguoI18n && root.HongguoI18n.t ? root.HongguoI18n.t(key, params, fallback) : fallback;
  }
  function errorText(error) {
    var code = error && error.code;
    if (code === 'RESERVATION_RANK_TIMEOUT') return text('ui.reservationRankTimeout', '预约榜请求超时，请重试');
    if (code === 'RESERVATION_RANK_HTTP') return text('ui.reservationRankHTTP', '预约榜上游 HTTP {status}', { status: Number(error.upstreamStatus) || 0 });
    if (code === 'RESERVATION_RANK_FORMAT') return text('ui.reservationRankFormat', '预约榜上游数据格式异常');
    if (code === 'RESERVATION_RANK_NETWORK') return text('ui.reservationRankNetwork', '无法连接红果官网预约榜，请检查网络');
    var detail = error && typeof error === 'object' ? error.message : error;
    var i18n = root.HongguoI18n;
    if (detail && (!i18n || typeof i18n.locale !== 'function' || i18n.locale() === i18n.defaultLocale)) return String(detail);
    return text('common.networkFailed', '连接失败');
  }
  // Bounded metadata-only history, keyed by verified account and source.
  // A server cursor is never persisted across device/process identity changes.
  var recentKey = 'hongguo.recommendation.recent.v1';
  function recentStore() {
    var value;
    try { value = JSON.parse(root.localStorage.getItem(recentKey) || '[]'); } catch (ignored) {}
    return Array.isArray(value) ? value.slice(-54) : [];
  }
  function uniqueRecent(ids) {
    var seen = Object.create(null), result = [];
    (Array.isArray(ids) ? ids.slice(-540) : []).forEach(function (id) {
      if (typeof id !== 'string' || !/^[0-9]{1,24}$/.test(id) || seen[id]) return;
      seen[id] = true; result.push(id);
    });
    return result;
  }
  function readRecent(scope) {
    var entries = recentStore();
    for (var i=entries.length-1;i>=0;i--) {
      if (entries[i] && entries[i].scope === scope) return uniqueRecent(entries[i].ids);
    }
    return [];
  }
  function saveRecent(scope, ids) {
    if (!scope) return;
    var entries = recentStore().filter(function (entry) { return entry && typeof entry.scope === 'string' && entry.scope !== scope; });
    entries.push({scope:scope,ids:uniqueRecent(ids)});
    try { root.localStorage.setItem(recentKey, JSON.stringify(entries.slice(-54))); } catch (ignored) {}
  }
  // Networking and progressive local rendering share this controller. Old
  // replies are invalidated before aborting, including WebViews without AbortController.
  function createPager(options) {
    var p = { items: [], buffer: [], params: {}, cursor: {}, busy: false, error: '',
      more: true, loaded: false, generation: 0, emptyPages: 0, pagesLoaded: 0, seen: Object.create(null), request: null };
    var inFlight = null;
    p.renderParked = false;
    var recent = [], scope = null, savedCursors = Object.create(null), cursorKeys=[];
    function status() { if (options.status) options.status(p); }
    p.clearSavedCursors = function () { savedCursors = Object.create(null); cursorKeys = []; scope = null; recent = []; };
    p.cancel = function () {
      p.generation++;
      if (p.request) p.request.abort();
      p.request = null; p.busy = false; inFlight = null;
      status();
    };
    // A hidden page can release its rendered children without throwing away
    // pagination metadata, cursors, or the ability to continue from its tail.
    p.park = function () {
      if (!p.loaded || p.renderParked) return false;
      p.cancel(); p.renderParked = true; return true;
    };
    p.rebuild = function () {
      if (!p.renderParked) return false;
      p.renderParked = false; options.render(p.items, false, p); status(); return true;
    };
    // Closing a transient view (comments) abandons the session entirely.
    p.release = function () {
      p.cancel(); p.renderParked = false; p.parkedView = null; p.params = {}; p.cursor = {};
      p.items = []; p.buffer = []; p.seen = Object.create(null); p.more = false;
      p.loaded = false; p.error = ""; p.emptyPages = 0; p.pagesLoaded = 0; status();
    };
    p.reset = function (params) {
      p.renderParked = false; p.parkedView = null;
      // Preserve a healthy in-process cursor when switching sources or asking for
      // another batch. Exhaustion/stall starts a fresh server session; recent
      // IDs survive both cases. Account identity is included in every key.
      if (options.recentScope && scope && p.loaded && p.more && !p.error && Object.keys(p.cursor).length) {
        savedCursors[scope] = Object.assign({},p.cursor);
        cursorKeys = cursorKeys.filter(function(key){return key!==scope;});cursorKeys.push(scope);
        while(cursorKeys.length>54) delete savedCursors[cursorKeys.shift()];
      } else if (scope) delete savedCursors[scope];
      p.cancel(); p.params = Object.assign({}, params || {}); p.cursor = {};
      scope = options.recentScope ? options.recentScope(p.params) : null;
      recent = scope ? readRecent(scope) : [];
      if (scope && savedCursors[scope]) p.cursor = Object.assign({},savedCursors[scope]);
      p.recentScope = scope;
      p.items = []; p.buffer = []; p.seen = Object.create(null); p.more = true;
      p.loaded = false; p.error = ''; p.emptyPages = 0; p.pagesLoaded = 0;
      if (options.clear) options.clear();
      status(); return p.load();
    };
    p.hasMore = function () { return p.buffer.length > 0 || p.more; };
    p.local = function (items, count) {
      p.renderParked = false;
      p.items = items.slice(0, count); p.buffer = items.slice(count);
      p.loaded = true; p.more = false; p.error = ''; p.pagesLoaded = 0; status();
    };
    function flush() {
      var rows = p.buffer.splice(0, options.pageSize || 20);
      var append = p.loaded;
      p.items = p.items.concat(rows); p.loaded = true;
      options.render(rows, append, p);
      return rows;
    }
    p.load = function (retry) {
      if (p.busy) return inFlight;
      if (p.renderParked) p.rebuild();
      if (p.error && !retry || !p.hasMore()) return Promise.resolve([]);
      if (p.buffer.length) {
        var added = flush(); status();
        if (options.after) options.after(p);
        return Promise.resolve(added);
      }
      var generation = p.generation;
      var previousOffset = Number(p.cursor.offset) || 0;
      var params = Object.assign({}, p.params, p.cursor);
      params.shown = scope ? recent.slice(-200).join(',') : p.items.slice(-200).map(function (item) { return item.series_id; }).join(',');
      p.request = typeof AbortController === 'function' ? new AbortController() : null;
      var signal = p.request && p.request.signal;
      p.busy = true; p.error = ''; status();
      inFlight = Promise.resolve().then(function () { if (generation !== p.generation) return null; return options.request(params, signal); })
        .then(function (data) {
          if (generation !== p.generation) return [];
          if (options.metadata) options.metadata(data, p);
          var recentSeen = Object.create(null);
          if (scope) recent.forEach(function(id){recentSeen[id]=true;});
          var newRecent = [];
          (data.items || []).forEach(function (item) {
            var key = item && (options.key ? options.key(item) : item.reservation_id || item.series_id);
            if (!key || p.seen[key] || recentSeen[key]) return;
            p.seen[key] = true; p.buffer.push(item);
            if (scope && /^[0-9]{1,24}$/.test(String(key))) newRecent.push(String(key));
          });
          if (scope && newRecent.length) {
            recent = uniqueRecent(recent.concat(newRecent));
            saveRecent(scope,recent);
          }
          var next = Number(data.next_offset) || 0;
          var previousCursor = p.cursor;
          p.cursor = options.cursor ? options.cursor(data, previousCursor) : { offset: next, session_id: data.session_id || p.cursor.session_id || '',
            search_id: data.search_id || '', passback: data.passback || '', source: data.source || '' };
          p.emptyPages = p.buffer.length ? 0 : p.emptyPages + 1;
          var advances = options.cursor ? JSON.stringify(p.cursor) !== JSON.stringify(previousCursor) && Object.keys(p.cursor).length > 0 : next > previousOffset;
          p.more = !!data.has_more && advances && p.emptyPages < 3 && (!options.recentScope || String(p.params.channel) === '45' || p.pagesLoaded < 99);
          p.pagesLoaded++;
          return flush();
        }).catch(function (error) {
          if (generation !== p.generation || error.name === 'AbortError') return [];
          p.error = errorText(error); return [];
        }).then(function (added) {
          if (generation === p.generation) {
            p.busy = false; p.request = null; inFlight = null; status();
            if (options.after) options.after(p);
            if (!p.error && options.recentScope && String(p.params.channel) !== '45' && !added.length && p.hasMore()) return p.load();
            if (!p.error && Number(options.prefetchPages) > 0 && p.pagesLoaded <= Number(options.prefetchPages) && p.hasMore()) p.load();
          }
          return added;
        });
      return inFlight;
    };
    return p;
  }
  root.HongguoPagination = { create: createPager };
  if (typeof module === 'object' && module.exports) module.exports = root.HongguoPagination;
})(typeof window !== 'undefined' ? window : globalThis);
