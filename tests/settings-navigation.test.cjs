const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { create } = require('../core/cmd/hongguotv/ui/settings-navigation.js');

const ids = ['interface', 'playback', 'danmaku', 'system'];

function element(attrs = {}, classes = [], rect = { left: 0, top: 0, width: 80, height: 42 }) {
  const tokens = new Set(classes), events = {};
  return {
    attrs, events, rect, children: [], parent: null, scrollTop: 0,
    classList: {
      contains: token => tokens.has(token),
      add: token => tokens.add(token),
      toggle: (token, enabled) => enabled ? tokens.add(token) : tokens.delete(token)
    },
    getAttribute: key => attrs[key] || null,
    setAttribute: (key, value) => { attrs[key] = value; },
    contains(node) { return node === this || this.children.some(child => child.contains(node)); },
    closest(selector) {
      if (selector === '.settings-card[data-settings-group]' && this.classList.contains('settings-card')) return this;
      return this.parent ? this.parent.closest(selector) : null;
    },
    getBoundingClientRect() { return this.rect; },
    addEventListener(name, fn) { events[name] = fn; }
  };
}

function makeFixture(desktop = false) {
  const page = element(), content = element(), sidebar = element();
  content.clientHeight = 300;
  content.scrollHeight = 480;
  content.rect = { top: 0, bottom: 300, width: 600, height: 300 };
  const buttons = ids.map(id => element({ 'data-settings-category': id }, ['settings-category']));
  page.children = [...buttons, content];
  for (const child of page.children) child.parent = page;
  const cards = {};
  function card(id, group, options, hidden = false) {
    const node = element({ 'data-settings-group': group }, ['settings-card', ...(hidden ? ['is-hidden'] : [])]);
    for (const [i, option] of options.entries()) {
      const action = element({
        'data-focus': id + '-' + i,
        ...(option.pressed ? { 'aria-pressed': 'true' } : {})
      }, [], option.rect);
      action.disabled = option.disabled;
      action.parent = node;
      action.getBoundingClientRect = () => ({
        ...action.rect, top: action.rect.top - content.scrollTop,
        bottom: action.rect.top + action.rect.height - content.scrollTop
      });
      node.children.push(action);
    }
    node.querySelectorAll = () => node.children;
    node.parent = content;
    content.children.push(node);
    cards[id] = node;
    return node;
  }
  const rect = (left, top) => ({ left, top, width: 80, height: 42 });
  card('display', 'interface', [{ rect: rect(200,100) }, { pressed: true, rect: rect(300,100) }]);
  card('startup', 'interface', [{ rect: rect(200,230) }, { rect: rect(300,230) }, { pressed: true, rect: rect(200,280) }]);
  card('locale', 'interface', [{ rect: rect(200,380) }]);
  card('direction', 'playback', [{ rect: rect(200,100) }, { pressed: true, rect: rect(300,100) }]);
  card('inapplicable', 'playback', [{ rect: rect(200,200) }], true);
  card('portrait', 'playback', [{ rect: rect(200,300) }]);
  card('size', 'danmaku', [{ rect: rect(200,100) }]);
  card('version', 'system', [{ rect: rect(200,100), disabled: true }]);
  card('repair', 'system', [{ rect: rect(200,200) }, { rect: rect(300,280) }]);
  page.querySelectorAll = () => buttons;
  content.querySelectorAll = selector => {
    const group = selector.match(/data-settings-group="([^"]+)"/)[1];
    return content.children.filter(card => card.getAttribute('data-settings-group') === group);
  };
  const focus = [];
  let navigation;
  navigation = create({
    page, content, desktop,
    isFocusTarget(node) {
      return !node.disabled && !node.parent.classList.contains('is-hidden') &&
        node.parent.getAttribute('data-settings-group') === page.getAttribute('data-active-settings-group');
    },
    focus: node => focus.push(node)
  });
  return { page, content, buttons, cards, sidebar, navigation, focus };
}

test('category focus updates the visible group, resets scroll only when switching, and keeps rail focus state', () => {
  const f = makeFixture();
  assert.ok(f.page.classList.contains('is-grouped'));
  assert.equal(f.navigation.selected(), f.buttons[0]);
  assert.equal(f.buttons[0].getAttribute('aria-pressed'), 'true');
  f.content.scrollTop = 120;
  f.navigation.prepareFocus(f.buttons[0]);
  assert.equal(f.content.scrollTop, 120);
  assert.equal(f.navigation.move(f.buttons[0], 'down', f.sidebar), f.buttons[1]);
  f.buttons[1].events.focus();
  assert.equal(f.page.getAttribute('data-active-settings-group'), 'playback');
  assert.equal(f.buttons[0].getAttribute('aria-pressed'), 'false');
  assert.equal(f.buttons[1].getAttribute('aria-pressed'), 'true');
  assert.equal(f.content.scrollTop, 0);
  assert.equal(f.navigation.move(f.buttons[0], 'up', f.sidebar), null);
  assert.equal(f.navigation.move(f.buttons[3], 'down', f.sidebar), null);
  assert.equal(f.navigation.move(f.buttons[1], 'left', f.sidebar), f.sidebar);
});

test('right/OK enters the selected option, directional keys traverse wrapped rows and return to category', () => {
  const f = makeFixture();
  const [expanded, icons] = f.cards.display.children;
  const [recommend, rank, history] = f.cards.startup.children;
  const language = f.cards.locale.children[0];
  assert.equal(f.navigation.move(f.buttons[0], 'right', f.sidebar), icons);
  f.buttons[0].events.click();
  assert.deepEqual(f.focus, [icons]);
  assert.equal(f.navigation.move(icons, 'left', f.sidebar), expanded);
  assert.equal(f.navigation.move(expanded, 'left', f.sidebar), f.buttons[0]);
  assert.equal(f.navigation.move(icons, 'down', f.sidebar), history);
  assert.equal(f.navigation.move(history, 'up', f.sidebar), recommend);
  assert.equal(f.navigation.move(recommend, 'right', f.sidebar), rank);
  assert.equal(f.navigation.move(history, 'down', f.sidebar), language);
  assert.equal(f.navigation.move(language, 'down', f.sidebar), null);
  assert.equal(f.navigation.backTarget(language), f.buttons[0]);
  assert.equal(f.navigation.backTarget(f.buttons[0]), null);
});

test('desktop category mouse click selects without jumping to an option; keyboard still enters it', () => {
  const f = makeFixture(true);
  f.content.scrollTop = 100;
  f.buttons[1].events.focus();
  f.buttons[1].events.click({ detail: 1 });
  assert.equal(f.navigation.selected(), f.buttons[1]);
  assert.equal(f.content.scrollTop, 0);
  assert.deepEqual(f.focus, []);
  f.content.scrollTop = 50;
  f.buttons[1].events.click({ detail: 1 });
  assert.equal(f.content.scrollTop, 50, 'clicking current category preserves scroll');
  f.buttons[1].events.click({ detail: 0 });
  assert.deepEqual(f.focus, [f.cards.direction.children[1]]);
});

test('first and last control rows reveal category edges, not just the focused button', () => {
  const f = makeFixture();
  const [expanded, icons] = f.cards.display.children;
  const [recommend, rank, history] = f.cards.startup.children;
  const [language] = f.cards.locale.children;
  // Focus is already visible, but the leading heading is clipped.
  f.content.scrollTop = 80;
  f.navigation.revealEdge(expanded);
  assert.equal(f.content.scrollTop, 0);
  f.content.scrollTop = 80;
  f.navigation.revealEdge(icons);
  assert.equal(f.content.scrollTop, 0);
  // Do not jump the scroll position on an ordinary middle-card focus.
  f.content.scrollTop = 90;
  f.navigation.revealEdge(rank);
  assert.equal(f.content.scrollTop, 90);
  f.navigation.revealEdge(history);
  assert.equal(f.content.scrollTop, 90);
  // Last action is visible, but trailing content is still clipped.
  f.content.scrollTop = 140;
  f.navigation.revealEdge(language);
  assert.equal(f.content.scrollTop, 180);
});

test('extra boundary keys reveal long leading and trailing non-focusable content', () => {
  const f = makeFixture();
  const [expanded] = f.cards.display.children;
  const [language] = f.cards.locale.children;
  for (const card of [f.cards.display, f.cards.startup, f.cards.locale]) {
    for (const target of card.children) target.rect.top += 220;
  }
  f.content.scrollHeight = 1050;
  f.content.scrollTop = 200;
  f.navigation.revealEdge(expanded);
  assert.equal(f.content.scrollTop, 200, 'keep focus visible when heading is distant');
  assert.equal(f.navigation.move(expanded, 'up', f.sidebar), null);
  assert.equal(f.content.scrollTop, 0, 'extra Up reveals leading content');
  f.content.scrollTop = 400;
  f.navigation.revealEdge(language);
  assert.equal(f.content.scrollTop, 400, 'do not hide last action automatically');
  assert.equal(f.navigation.move(language, 'down', f.sidebar), null);
  assert.equal(f.content.scrollTop, 750, 'extra Down reveals trailing content');
});

test('platform-hidden cards and disabled controls are skipped; explicit repair shortcuts reveal their group', () => {
  const f = makeFixture();
  f.navigation.prepareFocus(f.buttons[1]);
  assert.equal(f.navigation.move(f.buttons[1], 'right', f.sidebar), f.cards.direction.children[1]);
  assert.equal(f.navigation.move(f.cards.direction.children[1], 'down', f.sidebar), f.cards.portrait.children[0]);
  assert.equal(f.navigation.move(f.cards.portrait.children[0], 'up', f.sidebar), f.cards.direction.children[1]);
  f.navigation.prepareFocus(f.cards.repair.children[1]);
  assert.equal(f.navigation.selected(), f.buttons[3]);
  assert.equal(f.navigation.move(f.buttons[3], 'right', f.sidebar), f.cards.repair.children[0]);
  assert.equal(f.navigation.move(f.cards.repair.children[0], 'down', f.sidebar), f.cards.repair.children[1]);
  assert.equal(f.navigation.backTarget(f.cards.repair.children[1]), f.buttons[3]);
});

test('all existing setting cards belong to exactly one category and all locales cover the new navigation', () => {
  const base = '../core/cmd/hongguotv/ui/';
  const html = fs.readFileSync(require.resolve(base + 'index.html'), 'utf8');
  const part = html.slice(html.indexOf('id="settings-page"'), html.indexOf('id="recommended-apps-page"'));
  const cards = [...part.matchAll(/<(?:div|section) class="settings-card[^"]*" id="([^"]+)" data-settings-group="([^"]+)"/g)];
  const cardCount = [...part.matchAll(/class="settings-card /g)].length;
  assert.equal(cardCount, cards.length);
  assert.equal(new Set(cards.map(match => match[1])).size, cardCount);
  assert.deepEqual(new Set(cards.map(match => match[2])), new Set(ids));
  const app = fs.readFileSync(require.resolve(base + 'app.js'), 'utf8');
  assert.match(app, /settingsNavigation = window\.HongguoSettingsNavigation/);
  assert.match(app, /settingsNavigation = [^\n]+\n\s+page: settingsPage,\n\s+desktop: desktopShell,/);
  for (const locale of ['zh-CN', 'zh-TW', 'ja-JP']) {
    const strings = fs.readFileSync(require.resolve(base + 'locales/' + locale + '.js'), 'utf8');
    for (const key of ['categories', 'categoryInterface', 'categoryPlayback', 'categoryDanmaku', 'categorySystem']) assert.ok(strings.includes('settings.' + key));
  }
});
