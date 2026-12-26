(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.HongguoReservationConfirmation = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  // A single write per pending item. Confirm through the existing account
  // list, with bounded pagination and a finite deadline. Never poll or
  // repeat a write automatically; a later click checks status only.
  function create(options) {
    var entries = Object.create(null), generation = 0;
    var now = options.now || Date.now, later = options.setTimeout || setTimeout, clear = options.clearTimeout || clearTimeout;
    var checkDelay = 5000, retryAfter = 60000, deadline = options.deadlineMs || 5000, maxPages = 4, maxEntries = 48;
    function pending(id) { return !!entries[id]; }
    function reset() {
      generation++;
      Object.keys(entries).forEach(function (id) {
        var entry = entries[id];
        if (entry.abort) entry.abort();
      });
      entries = Object.create(null);
    }
    function pendingResult(entry, retryAllowed) {
      return { accepted: true, confirmed: false, reserved: entry.desired, pending: !retryAllowed, retryAllowed: !!retryAllowed };
    }
    function check(entry, epoch) {
      if (entry.checking || entry.nextCheck > now()) return Promise.resolve(pendingResult(entry));
      entry.checking = true;
      entry.nextCheck = now() + checkDelay;
      var request = typeof AbortController === 'function' ? new AbortController() : null;
      return new Promise(function (resolve) {
        var done = false, timer, pageCount = 0;
        function finish(known, present) {
          if (done) return;
          done = true; clear(timer);
          if (request) request.abort();
          entry.abort = null; entry.checking = false;
          if (epoch !== generation || entries[entry.id] !== entry) { resolve(pendingResult(entry)); return; }
          if (known && present === entry.desired) {
            delete entries[entry.id]; resolve({ accepted: true, confirmed: true, reserved: entry.desired }); return;
          }
          // Only a complete opposite-state read after the settling interval
          // permits another explicit write. Incomplete or failed reads never
          // turn the check button into a duplicate write.
          if (known && now() - entry.created >= retryAfter) {
            delete entries[entry.id]; resolve(pendingResult(entry, true)); return;
          }
          resolve(pendingResult(entry));
        }
        entry.abort = function () { finish(false, false); };
        timer = later(function () { finish(false, false); }, deadline);
        function scan(mode, offset, session, seen, uncertain) {
          if (done || epoch !== generation || pageCount >= maxPages) { finish(false, false); return; }
          pageCount++;
          var q = { mode: mode, offset: String(offset) };
          if (session) q.session_id = session;
          Promise.resolve().then(function () {
            if (done || epoch !== generation) return null;
            return options.read(q, request && request.signal);
          }).then(function (page) {
            if (done) return;
            if (!page || !Array.isArray(page.items)) { finish(false, false); return; }
            if (page.items.some(function (item) { return item && String(item.reservation_id || '') === entry.id; })) { finish(true, true); return; }
            page.items.forEach(function (item) { if (!item || !item.reservation_id) uncertain = true; else seen[String(item.reservation_id)] = true; });
            var next = Number(page.next_offset);
            if (page.has_more) {
              if (!isFinite(next) || next <= offset) { finish(false, false); return; }
              scan(mode, next, page.session_id || session, seen, uncertain); return;
            }
            // For absence, require the reported account total to match our
            // traversed rows. A collapsed/invalid cursor cannot prove removal.
            var total = mode === 'upcoming' ? page.offline_total_count : page.online_total_count;
            var complete = !uncertain && typeof total === 'number' && isFinite(total) && total >= 0 && Object.keys(seen).length >= total;
            if (mode === 'upcoming') {
              // An episode may have come online during the write.
              scan('online', 0, '', Object.create(null), !complete); return;
            }
            finish(complete, false);
          }).catch(function () { finish(false, false); });
        }
        scan('upcoming', 0, '', Object.create(null), false);
      });
    }
    function submit(id, desired, signal) {
      id = String(id || '');
      if (!id) return Promise.reject(new Error('Invalid reservation ID'));
      var entry = entries[id], epoch = generation;
      if (entry) {
        if (entry.writing) return Promise.resolve(pendingResult(entry));
        return check(entry, epoch);
      }
      // Evict only old, inactive intents when starting a different action.
      // The current item's pending entry is always checked above.
      Object.keys(entries).forEach(function (key) {
        var old = entries[key];
        if (!old.writing && !old.checking && now() - old.created > 10 * 60000) delete entries[key];
      });
      if (Object.keys(entries).length >= maxEntries) return Promise.resolve({ accepted: true, confirmed: false, reserved: !!desired, limit: true });
      entry = { id: id, desired: !!desired, writing: true, checking: false, created: now(), nextCheck: 0 };
      entries[id] = entry;
      return Promise.resolve().then(function () {
        if (epoch !== generation) return null;
        return options.write(id, entry.desired, signal);
      }).then(function (result) {
        if (epoch !== generation || entries[id] !== entry) return pendingResult(entry);
        entry.writing = false;
        if (!result || !result.accepted) {
          delete entries[id]; throw new Error('Reservation not accepted');
        }
        if (result.confirmed) {
          delete entries[id]; return { accepted: true, confirmed: true, reserved: entry.desired };
        }
        return check(entry, epoch);
      }).catch(function (error) {
        if (epoch === generation && entries[id] === entry) {
          entry.writing = false;
          if (error && (error.status === 400 || error.status === 401 || error.status === 409)) delete entries[id];
          // Transport failures/429/502 may follow a committed write. Preserve
          // the intent so the next click reads, rather than writes, until a
          // complete opposite-state read after the settling window.
          else entry.nextCheck = now() + checkDelay;
        }
        throw error;
      });
    }
    return { submit: submit, pending: pending, reset: reset };
  }
  return { create: create };
});
