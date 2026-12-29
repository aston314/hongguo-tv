(function(root) {
  'use strict';

  function savedProfiles(data) {
    var list = data && data.profiles_supported === true && Array.isArray(data.profiles) ? data.profiles : [];
    var active = data && data.profile ? String(data.profile.uid || '') : '';
    var seen = Object.create(null);
    return list.filter(function (profile) {
      var uid = profile && String(profile.uid || '');
      if (!uid || !/^\d{1,32}$/.test(uid) || /^0+$/.test(uid) || seen[uid] || uid === active || profile.active) return false;
      seen[uid] = true;
      return true;
    }).slice(0, 16).map(function (profile) {
      return { uid: String(profile.uid), name: String(profile.name || '').slice(0, 100), phone: String(profile.phone || '').slice(0, 32) };
    });
  }

  // Keep keyed DOM nodes across polling updates, preserving keyboard/TV focus.
  // The server exposes public profile fields only; never retain session data.
  function create(options) {
    var doc = options.document;
    var panel = doc.getElementById('account-profiles');
    var list = doc.getElementById('account-profile-list');
    var add = doc.getElementById('account-add-profile');
    var guest = doc.getElementById('account-use-guest');
    var rows = [];
    function make(profile) {
      var row = doc.createElement('div'); row.className = 'account-profile-row';
      var button = doc.createElement('button'); button.type = 'button'; button.className = 'account-action account-profile-switch';
      button.setAttribute('data-focus', 'account-switch-' + profile.uid);
      var name = doc.createElement('span'); name.className = 'account-profile-label'; button.appendChild(name);
      var phone = doc.createElement('small'); phone.className = 'account-profile-phone'; button.appendChild(phone);
      var forget = doc.createElement('button'); forget.type = 'button'; forget.className = 'account-action account-profile-forget';
      forget.setAttribute('data-focus', 'account-forget-' + profile.uid);
      button.addEventListener('click', function () { if (!button.disabled) options.switchTo(profile.uid); });
      forget.addEventListener('click', function () { if (!forget.disabled) options.forget(profile.uid); });
      row.appendChild(button); row.appendChild(forget);
      return { uid: profile.uid, row: row, button: button, name: name, phone: phone, forget: forget };
    }
    function render(data, busy, loginView) {
      var profiles = savedProfiles(data);
      var supported = !!(data && data.profiles_supported === true);
      var logged = !!(data && data.logged_in);
      panel.classList.toggle('is-hidden', !supported || !!loginView);
      add.classList.toggle('is-hidden', false);
      add.disabled = !!busy;
      if (guest) { guest.classList.toggle('is-hidden', !logged); guest.disabled = !!busy || !logged; }
      var previousFocus = doc.activeElement;
      var oldRow = rows.filter(function (r) { return r.button === previousFocus || r.forget === previousFocus; })[0];
      var next = [];
      profiles.forEach(function (p) {
        var r = rows.filter(function (entry) { return entry.uid === p.uid; })[0] || make(p);
        r.name.textContent = p.name || options.text('ui.accountProfileUnnamed', '红果账号');
        r.phone.textContent = p.phone || '';
        r.button.setAttribute('aria-label', options.text('ui.accountSwitchTo', '切换到 {name}', { name: r.name.textContent }));
        r.forget.textContent = options.text('account.forgetProfile', '移除');
        r.forget.setAttribute('aria-label', options.text('ui.accountForgetNamed', '移除 {name}', { name: r.name.textContent }));
        r.button.disabled = r.forget.disabled = !!busy;
        next.push(r);
      });
      rows.forEach(function (r) { if (next.indexOf(r) < 0 && r.row.parentNode === list) list.removeChild(r.row); });
      next.forEach(function(r,index) {
        if (list.children[index] !== r.row) list.insertBefore(r.row, list.children[index] || null);
      });
      rows = next;
      return oldRow && rows.indexOf(oldRow) < 0 ? true : false;
    }
    add.addEventListener('click', function () { if (!add.disabled) options.add(); });
    if (guest) guest.addEventListener('click', function () { if (!guest.disabled) options.guest(); });
    return { render: render };
  }
  var api = { create: create, savedProfiles: savedProfiles };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.HongguoAccountProfiles = api;
}(typeof window !== 'undefined' ? window : this));
