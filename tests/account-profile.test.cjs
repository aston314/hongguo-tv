const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const display = require('../webos/service/account-profile');
const createAccount = require('../webos/service/account');
const cases = require('../core/cmd/hongguotv/testdata/account-profile.json');
const owner = '7391234567890123456';

for (const scenario of cases) {
  test('webOS display profile shape: ' + scenario.case, () => {
    assert.deepEqual(display.extract(scenario.payload, scenario.uid), { name: scenario.name, avatar: scenario.avatar });
  });
}
function response(payload, headers = {}) {
  return { status: 200, headers, body: Buffer.from(JSON.stringify(payload)) };
}
function setup(t, transport) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-profile-378-'));
  const account = createAccount({ dataDir: dir, requestBuffer: transport });
  account.state.session.registered = true;
  account.state.session.token = 'fixture-current-token';
  account.state.session.cookies.sessionid = 'fixture-current-session';
  account.state.profile = { uid: owner, name: '用户12345678', phone: '138****0000' };
  account.save();
  t.after(() => { account.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { account, dir };
}

test('webOS refresh uses info first, persists avatar/name and keeps the active identity/session', async t => {
  const calls = [];
  const { account, dir } = setup(t, async (target, method, headers) => {
    const parsed = new URL(target); calls.push(parsed);
    assert.equal(headers['X-Tt-Token'], 'fixture-current-token');
    return response({ code: 0, data: { user_name: '官方昵称', expand_avatar_url: 'https://p3-reading.byteimg.com/avatar.jpg' } }, { 'x-tt-token': 'fixture-must-not-overwrite-token' });
  });
  await Promise.all([account.refreshProfile(), account.refreshProfile()]);
  assert.equal(calls.length, 1, 'concurrent refreshes share one bounded operation');
  assert.equal(calls[0].pathname, '/reading/user/info/v1/');
  assert.equal(account.state.profile.name, '官方昵称');
  assert.equal(account.state.profile.uid, owner);
  assert.equal(account.state.profile.phone, '138****0000');
  assert.equal(account.state.session.token, 'fixture-current-token');
  const restored = createAccount({ dataDir: dir }); t.after(() => restored.close());
  assert.deepEqual(restored.state.profile, account.state.profile);
});

test('webOS fills missing nickname from ugc_user.base_info and preserves the info avatar', async t => {
  const calls = [];
  const { account } = setup(t, async target => {
    const parsed = new URL(target); calls.push(parsed);
    if (parsed.pathname === '/reading/user/info/v1/') return response({ code: 0, data: { user_name: '用户12345678', avatar_url: 'https://p3-reading.byteimg.com/info.jpg' } });
    assert.equal(parsed.searchParams.get('target_user_id'), owner);
    assert.equal(parsed.searchParams.get('user_id'), owner);
    return response({ code: 0, data: { ugc_user: { user_id_str: owner, base_info: { user_name: '官方昵称', user_avatar: 'https://p3-reading.byteimg.com/fallback.jpg' } } } });
  });
  await account.refreshProfile();
  assert.equal(calls.length, 2);
  assert.equal(account.state.profile.name, '官方昵称');
  assert.equal(account.state.profile.avatar, 'https://p3-reading.byteimg.com/info.jpg');
});

test('webOS failed, placeholder, mismatched and rejected replies keep enriched metadata and login usable', async t => {
  let payload = { code: 0, data: { user_name: '官方昵称', avatar_url: 'https://p3-reading.byteimg.com/avatar.jpg' } };
  const { account } = setup(t, async () => { if (payload instanceof Error) throw payload; return response(payload); });
  await account.refreshProfile();
  const want = { ...account.state.profile };
  for (const next of [new Error('upstream unavailable'), { code: 0, data: { name: '用户12345678' } }, { code: 0, data: { user_id: '987654321', user_name: '错误账号' } }, { code: 0, data: { error_code: 401, user_name: '失败内容' } }]) {
    payload = next; await account.refreshProfile();
    assert.deepEqual(account.state.profile, want);
    assert.equal(account.status().logged_in, true);
    assert.equal(account.syncError, '');
  }
});

test('webOS restored sessions refresh and synchronize once on service start; polling status never refetches', async t => {
  const calls = [];
  const { dir } = setup(t, async () => response({ code: 0, data: {} }));
  const restored = createAccount({ dataDir: dir, requestBuffer: async target => {
    const route = new URL(target).pathname; calls.push(route);
    if (route === '/reading/bookapi/read_history/list/v') return response({ code: 0, data: { data_list: [], has_more: false } });
    if (route === '/reading/bookapi/bookshelf/video/list/v') return response({ code: 0, data: { video_shelf_info: [] } });
    if (route === '/reading/ugc/action/mget/v') return response({ code: 0, data: { mixed_data_list: [], has_more: false } });
    assert.equal(route, '/reading/user/info/v1/');
    return response({ code: 0, data: { user_name: '官方昵称', avatar_url: 'https://p3-reading.byteimg.com/a.jpg' } });
  } });
  t.after(() => restored.close());
  assert.equal(restored.status().profile.name, '用户12345678');
  restored.startProfileRefresh(); await Promise.all([restored.profilePromise, restored.syncPromise]);
  restored.startProfileRefresh();
  for (let i = 0; i < 20; i++) restored.status();
  assert.equal(calls.length, 4);
  assert.equal(new Set(calls).size, 4);
  assert.equal(restored.status().profile.name, '官方昵称');
  assert(restored.status().sync.last_sync > 0);
});

test('webOS late replies cannot modify a new login, even with the same UID', async t => {
  let deliver;
  const { account } = setup(t, () => new Promise(resolve => { deliver = resolve; }));
  const pending = account.refreshProfile();
  await new Promise(resolve => setImmediate(resolve));
  account.logout();
  account.state.session.registered = true; account.state.session.token = 'fixture-new-token';
  account.state.profile = { uid: owner, name: '新会话' }; account.save();
  deliver(response({ code: 0, data: { user_name: '旧会话', avatar_url: 'https://p3-reading.byteimg.com/old.jpg' } }));
  await pending;
  assert.deepEqual(account.state.profile, { uid: owner, name: '新会话' });
  assert.equal(account.state.session.token, 'fixture-new-token');
});

test('webOS optional profile persistence failure retains the current profile', async t => {
  const { account } = setup(t, async () => response({ code: 0, data: { user_name: '官方昵称', avatar_url: 'https://p3-reading.byteimg.com/a.jpg' } }));
  const want = { ...account.state.profile };
  account.writeState = () => { throw new Error('disk unavailable'); };
  await account.refreshProfile();
  assert.deepEqual(account.state.profile, want);
  assert.equal(account.status().logged_in, true);
});

test('webOS bounded fallback timeout still keeps useful info metadata', async () => {
  const profile = await display.fetch((pathname) => {
    if (pathname === '/reading/user/info/v1/') return Promise.resolve({ code: 0, data: { user_name: '官方昵称' } });
    return new Promise(() => {});
  }, owner, () => true, 10);
  assert.deepEqual(profile, { name: '官方昵称', avatar: '' });
});

const source = fs.readFileSync(require.resolve('../core/cmd/hongguotv/ui/app.js'), 'utf8');
function uiFixture() {
  const nodes = {};
  function node(id) {
    const classes = new Set(); const attrs = {};
    return { id, attrs, writes: 0, textContent: '',
      classList: { add: name => classes.add(name), remove: name => classes.delete(name), contains: name => classes.has(name) },
      setAttribute(key, value) { this.writes++; attrs[key] = value; },
      getAttribute: key => attrs[key], removeAttribute(key) { delete attrs[key]; } };
  }
  for (const id of ['account-name', 'account-phone-mask', 'account-avatar-image', 'account-avatar-fallback']) nodes[id] = node(id);
  const context = vm.createContext({ document: { getElementById: id => nodes[id] } });
  vm.runInContext(source.match(/  function renderAccountProfile\([^]*?\n  \}/)[0], context);
  return { nodes, render: context.renderAccountProfile };
}

test('account display loads official avatar once and preserves the icon until image load succeeds', () => {
  const { nodes, render } = uiFixture();
  const status = { logged_in: true, profile: { uid: owner, name: '<b>官方昵称</b>', phone: '138****0000', avatar: 'https://p3-reading.byteimg.com/avatar.jpg' } };
  render(status);
  const image = nodes['account-avatar-image'], fallback = nodes['account-avatar-fallback'];
  assert.equal(nodes['account-name'].textContent, '<b>官方昵称</b>', 'nickname uses textContent');
  assert.equal(image.classList.contains('is-hidden'), true);
  assert.equal(fallback.classList.contains('is-hidden'), false);
  image.onload();
  assert.equal(image.classList.contains('is-hidden'), false);
  assert.equal(fallback.classList.contains('is-hidden'), true);
  render(status); render(status);
  assert.equal(image.writes, 1, 'status polls never reload an unchanged avatar');
  image.onerror();
  assert.equal(image.classList.contains('is-hidden'), true);
  assert.equal(fallback.classList.contains('is-hidden'), false);
  render(status);
  assert.equal(image.writes, 1, 'failed image is not retried on every poll');
});

test('logout clears private display data; old avatar callbacks cannot affect the next account', () => {
  const { nodes, render } = uiFixture();
  render({ logged_in: true, profile: { uid: owner, name: '旧账号', avatar: 'https://p3-reading.byteimg.com/old.jpg' } });
  const image = nodes['account-avatar-image'], oldLoad = image.onload, oldError = image.onerror;
  render({ logged_in: false });
  assert.equal(nodes['account-name'].textContent, '');
  assert.equal(image.getAttribute('src'), undefined);
  render({ logged_in: true, profile: { uid: '987654321', name: '新账号', avatar: 'https://p3-reading.byteimg.com/new.jpg' } });
  image.onload(); oldError(); oldLoad();
  assert.equal(image.getAttribute('src'), 'https://p3-reading.byteimg.com/new.jpg');
  assert.equal(image.classList.contains('is-hidden'), false);
  for (const avatar of ['javascript:alert(1)', 'https://user:pass@example.test/a.jpg', 'file:///a.jpg']) {
    render({ logged_in: true, profile: { uid: owner, name: '官方昵称', avatar } });
    assert.equal(image.getAttribute('src'), undefined);
  }
});
