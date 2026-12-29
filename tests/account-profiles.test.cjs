const { test } = require('node:test');
const assert = require('node:assert/strict');
const { create, savedProfiles } = require('../core/cmd/hongguotv/ui/account-profiles.js');

const a = '1234567890123456781', b = '1234567890123456782', c = '1234567890123456783';
function fixture() {
  const nodes = {};
  const doc = { activeElement: null, getElementById: id => nodes[id], createElement: tag => new Node(tag) };
  class Node {
    constructor(tag) {
      this.tagName = tag; this.children = []; this.parentNode = null; this.attributes = new Map();
      this.listeners = {}; this.classes = new Set(); this.disabled = false;
      this.classList = { toggle: (name, value) => value ? this.classes.add(name) : this.classes.delete(name) };
      this.textContent = '';
    }
    appendChild(n) { return this.insertBefore(n, null); }
    insertBefore(n, before) { if (n.parentNode) n.parentNode.removeChild(n); const i = before ? this.children.indexOf(before) : this.children.length; this.children.splice(i, 0, n); n.parentNode = this; return n; }
    removeChild(n) { this.children.splice(this.children.indexOf(n), 1); n.parentNode = null; if (doc.activeElement === n) doc.activeElement = null; }
    setAttribute(k,v) { this.attributes.set(k, v); }
    addEventListener(k,fn) { this.listeners[k] = fn; }
    click() { if (this.listeners.click) this.listeners.click(); }
  }
  ['account-profiles','account-profile-list','account-add-profile','account-use-guest'].forEach(id => nodes[id] = new Node('div'));
  const switched = [], forgotten = [];
  const machine = create({ document: doc, text: (k,f,v) => f.replace('{name}',v && v.name || ''), switchTo: uid => switched.push(uid), add: () => switched.push('add'), guest: () => switched.push('guest'), forget: uid => forgotten.push(uid) });
  return { doc, nodes, machine, switched, forgotten };
}
function status(active, others) { return { profiles_supported: true, logged_in: !!active, profile: active ? { uid: active } : null, profiles: [{ uid: active, active: true }, ...others.map(uid => ({ uid, name: '账户'+uid.slice(-1), phone:'138****0000' }))] }; }

test('inactive summaries are de-duplicated, numeric and exclude all credentials', () => {
  const summaries = savedProfiles({ profiles_supported: true, profile: { uid: a }, profiles: [
    {uid:a}, {uid:b, name:'B', phone:'138****0000', token:'secret'}, {uid:b}, {uid:'../escape'}, {uid:'0'} ] });
  assert.deepEqual(summaries,[{uid:b,name:'B',phone:'138****0000'}]);
  assert.equal(savedProfiles({profiles:[{uid:b}]}).length,0);
});
test('polling preserves profile nodes, busy blocks clicks and actions use saved UID only', () => {
  const f = fixture(), list = f.nodes['account-profile-list'];
  f.machine.render(status(a,[b,c]), false);
  const row = list.children[0], [switchBtn, forgetBtn] = row.children;
  f.doc.activeElement = switchBtn;
  f.machine.render(status(a,[b,c]),false);
  assert.equal(list.children[0],row); assert.equal(f.doc.activeElement,switchBtn);
  switchBtn.click();forgetBtn.click();f.nodes['account-add-profile'].click();
  assert.deepEqual(f.switched,[b,'add']); assert.deepEqual(f.forgotten,[b]);
  f.machine.render(status(a,[b,c]),true);switchBtn.click();forgetBtn.click();f.nodes['account-add-profile'].click();
  assert.deepEqual(f.switched,[b,'add']); assert.deepEqual(f.forgotten,[b]);
  assert.equal(f.machine.render(status(b,[a,c]),false),true);
  assert.equal(list.children[0].children[0].attributes.get('data-focus'),'account-switch-'+a);
  f.machine.render(status(null,[a,b]),false);
  assert.equal(f.nodes['account-profiles'].classes.has('is-hidden'),false);
  assert.equal(f.nodes['account-add-profile'].classes.has('is-hidden'),false);
  assert.equal(f.nodes['account-use-guest'].classes.has('is-hidden'),true);
  f.machine.render(status(null,[a,b]),false,true);
  assert.equal(f.nodes['account-profiles'].classes.has('is-hidden'),true);
  f.machine.render({profiles_supported:false},false);
  assert.equal(f.nodes['account-profiles'].classes.has('is-hidden'),true);
  assert.equal(list.children.length,0);
});
