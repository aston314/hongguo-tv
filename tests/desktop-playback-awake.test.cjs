'use strict';
const assert = require('node:assert/strict');
const { create, wanted } = require('../core/cmd/hongguotv/ui/desktop-playback-awake.js');

function target() {
  const listeners = new Map();
  return {
    addEventListener(name, fn) { listeners.set(name, (listeners.get(name) || []).concat(fn)); },
    emit(name) { for (const fn of listeners.get(name) || []) fn(); }
  };
}

assert.equal(wanted(true, false, false), true);
assert.equal(wanted(false, false, false), false);
assert.equal(wanted(true, true, false), false);
assert.equal(wanted(true, false, true), false);

const win = target(), doc = target();
doc.hidden = false;
win.HongguoDesktop = { background: false };
let active = false, nextTimer = 1;
const timers = new Map(), reports = [];
win.setInterval = (fn) => { const id = nextTimer++; timers.set(id, fn); return id; };
win.clearInterval = (id) => timers.delete(id);
const controller = create({
  window: win, document: doc, playbackActive: () => active, heartbeatMs: 50,
  report: (value) => { reports.push(value); return Promise.reject(new Error('ignored')); }
});

controller.sync();
assert.deepEqual(reports, []);
active = true;
controller.sync();
assert.deepEqual(reports, [true]);
assert.equal(timers.size, 1);
for (const timer of [...timers.values()]) timer();
assert.deepEqual(reports, [true, true]);

active = false;
controller.sync();
assert.deepEqual(reports, [true, true, false]);
assert.equal(timers.size, 0);

active = true;
win.HongguoDesktop.background = true;
win.emit('focus');
assert.deepEqual(reports, [true, true, false]);
win.HongguoDesktop.background = false;
win.emit('focus');
assert.deepEqual(reports, [true, true, false, true]);

doc.hidden = true;
doc.emit('visibilitychange');
assert.deepEqual(reports, [true, true, false, true, false]);
doc.hidden = false;
active = false;
controller.sync();
assert.deepEqual(reports, [true, true, false, true, false]);

active = true;
controller.sync();
assert.deepEqual(reports.at(-1), true);
win.emit('pagehide');
assert.deepEqual(reports.at(-1), false);
assert.equal(timers.size, 0);
const count = reports.length;
win.emit('pagehide');
win.emit('focus');
assert.equal(reports.length, count);
console.log('desktop-playback-awake: ok');
