(function (root) {
  'use strict';
  // Public reservation chart only. Share requests with the chart and never
  // perform a season/account lookup per poster. Account state is applied by UI.
  function create(options) {
    var pages = Object.create(null), pending = Object.create(null), flight = null;
    var now = options.now || Date.now, ttl = options.ttl || 300000;
    var maxPages = 5, limit = 100;
    var pageTimeout = options.pageTimeout || 13000, searchTimeout = options.searchTimeout || 20000;
    function boundedRequest(offset) {
      var controller = typeof AbortController === 'function' ? new AbortController() : null;
      var timer;
      return Promise.race([
        Promise.resolve().then(function () { return options.request(offset, controller && controller.signal); }),
        new Promise(function (_, reject) { timer = setTimeout(function () { if (controller) controller.abort(); reject(new Error('Reservation chart timed out')); }, pageTimeout); })
      ]).then(function (data) { clearTimeout(timer); return data; }, function (error) { clearTimeout(timer); throw error; });
    }
    function page(offset) {
      offset = Number(offset) || 0;
      if (offset >= limit || offset < 0 || offset % 20 !== 0) return boundedRequest(offset);
      var cached = pages[offset];
      if (cached && now() - cached.time < ttl) return Promise.resolve(cached.data);
      if (pending[offset]) return pending[offset];
      pending[offset] = boundedRequest(offset).then(function (data) {
        if (!data || !Array.isArray(data.items)) throw new Error('Invalid reservation chart');
        // Cache only immutable public fields; consumers may mutate reserved.
        var clean = Object.assign({}, data, { items: data.items.slice(0, 20).map(function (item) {
          return Object.assign({}, item, { reserved: false });
        }) });
        pages[offset] = { time: now(), data: clean };
        delete pending[offset]; return clean;
      }, function (error) { delete pending[offset]; throw error; }).catch(function (error) { delete pending[offset]; throw error; });
      return pending[offset];
    }
    function getPage(offset) {
      return page(offset).then(function (data) { return Object.assign({}, data, { items: (data.items || []).map(function (item) { return Object.assign({}, item); }) }); });
    }
    function load() {
      if (flight) return flight;
      var items = [], seen = Object.create(null), started = now(), expired = false, timer;
      function step(offset, count) {
        if (expired || count >= maxPages || now() - started >= searchTimeout) return Promise.resolve({ items: items, partial: true });
        return page(offset).then(function (data) {
          if (expired) return { items: items, partial: true };
          (data.items || []).forEach(function (item) {
            var id = item && item.reservation_id;
            if (!item || item.upcoming !== true || !id || !/^\d{1,20}$/.test(String(id)) || String(id) === '0' || seen[id] || items.length >= limit) return;
            seen[id] = true; items.push(Object.assign({}, item));
          });
          if (!data.has_more) return { items: items, partial: false };
          var next = Number(data.next_offset);
          if (next !== offset + 20 || next >= limit) return { items: items, partial: true };
          return step(next, count + 1);
        }).catch(function () { return { items: items, partial: true }; });
      }
      flight = Promise.race([step(0, 0), new Promise(function (resolve) {
        timer = setTimeout(function () { expired = true; resolve({ items: items.slice(), partial: true }); }, searchTimeout);
      })]).then(function (data) { clearTimeout(timer); flight = null; return data; }, function (error) { clearTimeout(timer); flight = null; throw error; });
      return flight;
    }
    return { getPage: getPage, load: load };
  }
  function normalize(value) {
    value = String(value || '').toLowerCase();
    if (typeof value.normalize === 'function') value = value.normalize('NFKC');
    return value.replace(/[\s\u3000\u3001\u3002\uff1a:·、！!？?《》“”"'（）()\-—_]/g, '');
  }
  function match(items, query, display) {
    var term = normalize(query), visibleTerm = normalize(display ? display(query) : query), detached = [];
    if (!term || !visibleTerm) return detached;
    (items || []).forEach(function (item) {
      if (!item || !item.title) return;
      var title = normalize(item.title), visible = normalize(display ? display(item.title) : item.title);
      if (title.indexOf(term) >= 0 || visible.indexOf(visibleTerm) >= 0) detached.push(Object.assign({}, item));
    });
    return detached;
  }
  root.HongguoReservationSearch = { create: create, match: match };
  if (typeof module === 'object' && module.exports) module.exports = root.HongguoReservationSearch;
})(typeof window !== 'undefined' ? window : globalThis);
