const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../core/cmd/hongguotv/ui');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const {set} = require(path.join(root, 'action-icons.js'));

function node(tag, ownerDocument) {
  const attrs = {};
  const el = {tag, ownerDocument, children: [], className: '',
    appendChild(child) { this.children.push(child); },
    setAttribute(name, value) { attrs[name] = value; },
    setAttributeNS(ns, name, value) { attrs[name] = value; },
    getAttribute(name) { return attrs[name]; },
    removeAttribute(name) { delete attrs[name]; },
    querySelector(selector) {
      for (const child of this.children) {
        if (selector === '.' + child.className || selector.split(', ').includes(child.tag)) return child;
        const match = child.querySelector(selector);
        if (match) return match;
      }
      return null;
    }
  };
  let value = '';
  Object.defineProperty(el, 'textContent', {
    get() { return value + el.children.map(child => child.textContent).join(''); },
    set(text) { value = text; el.children.length = 0; }
  });
  return el;
}
const document = {createElement(tag) {return node(tag, this);}, createElementNS(ns, tag) {return node(tag, this);}};

test('updates label, i18n and glyph without replacing the focused button or duplicating icons', () => {
  const button = node('button', document);
  button.setAttribute('data-focus', 'library-manage');
  button.setAttribute('data-i18n', 'common.manage');
  button.textContent = '管理';
  set(button, '管理', 'icon-edit', 'common.manage');
  const label = button.querySelector('.action-button-label');
  const glyph = button.querySelector('use');
  assert.equal(button.getAttribute('data-i18n'), undefined);
  assert.equal(button.getAttribute('data-action-icon'), 'true');
  assert.equal(label.getAttribute('data-i18n'), 'common.manage');
  assert.equal(glyph.getAttribute('xlink:href'), '#icon-edit');
  assert.equal(button.querySelector('svg').getAttribute('aria-hidden'), 'true');
  set(button, '完成', 'icon-check', 'common.done');
  assert.equal(button.querySelector('.action-button-label'), label);
  assert.equal(button.querySelector('use'), glyph);
  assert.equal(button.textContent, '完成');
  assert.equal(glyph.getAttribute('href'), '#icon-check');
  assert.equal(glyph.getAttribute('xlink:href'), '#icon-check');
  assert.equal(button.getAttribute('data-focus'), 'library-manage');
  set(button, '动态内容', 'icon-check');
  assert.equal(label.getAttribute('data-i18n'), undefined);
  assert.equal(button.children.length, 1);
});
test('does not add another icon to an existing custom icon control', () => {
  const button = node('button', document);
  const image = node('img', document);
  button.appendChild(image);
  set(button, '扫描', 'icon-target');
  assert.deepEqual(button.children, [image]);
});
test('static action glyphs resolve to the shared sprite, with settings and choices excluded', () => {
  const symbols = [...html.matchAll(/<symbol id="([^"]+)"/g)].map(m => m[1]);
  assert.equal(new Set(symbols).size, symbols.length);
  const buttons = [...html.matchAll(/<button\b[^>]*>[\s\S]*?<\/button>/g)].map(m => m[0]);
  const actions = buttons.filter(b => b.includes('action-button-content'));
  assert.ok(actions.length >= 50);
  for (const action of actions) {
    const refs = [...action.matchAll(/<use href="#([^"]+)" xlink:href="#([^"]+)"/g)];
    assert.equal(refs.length, 1);
    assert.equal(refs[0][1], refs[0][2]);
    assert.ok(symbols.includes(refs[0][1]));
    assert.ok(action.includes('action-button-label'));
    assert.match(action.split('>')[0], /data-action-icon="true"/);
    assert.doesNotMatch(action.split('>')[0], /data-i18n="[^"]+"/);
    assert.doesNotMatch(action.split('>')[0], /side-item|history-filter|rank-view-tab|watch-stat-kind|account-method/);
  }
  const settings = html.slice(html.indexOf('id="settings-page"'), html.indexOf('<section id="recommended-apps-page"'));
  assert.ok(settings.length > 0);
  assert.doesNotMatch(settings, /action-button-content/);
});
