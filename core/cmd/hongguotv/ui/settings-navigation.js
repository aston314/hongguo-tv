(function (root) {
  'use strict';

  // A separate focus graph for the fixed category rail and its scrollable
  // content. No platform preferences are changed by browsing the categories.
  function create(options) {
    var page = options.page;
    var content = options.content;
    var buttons = Array.prototype.slice.call(page.querySelectorAll('.settings-category'));
    var active = null;

    function category(id) {
      return buttons.filter(function (button) { return button.getAttribute('data-settings-category') === id; })[0] || null;
    }

    function select(id) {
      var button = category(id);
      if (!button) return false;
      if (active === id) return true;
      active = id;
      page.setAttribute('data-active-settings-group', id);
      buttons.forEach(function (node) {
        var selected = node === button;
        node.classList.toggle('is-active', selected);
        node.setAttribute('aria-pressed', selected ? 'true' : 'false');
      });
      content.scrollTop = 0;
      return true;
    }

    function selected() { return category(active); }

    function cardOf(node) {
      return node && node.closest && node.closest('.settings-card[data-settings-group]');
    }

    function prepareFocus(node) {
      if (!node || !page.contains(node)) return;
      if (buttons.indexOf(node) >= 0) {
        select(node.getAttribute('data-settings-category'));
        return;
      }
      // Explicit entry points (e.g. an announcement's playback-repair
      // shortcut) may request a control in a different category.
      var card = cardOf(node);
      if (card && !card.classList.contains('is-hidden')) select(card.getAttribute('data-settings-group'));
    }

    function targets(card) {
      return Array.prototype.filter.call(card.querySelectorAll('[data-focus]'), options.isFocusTarget);
    }

    function entries() {
      var cards = content.querySelectorAll('.settings-card[data-settings-group="' + active + '"]');
      return Array.prototype.map.call(cards, function (card) {
        return { card: card, targets: targets(card) };
      }).filter(function (entry) { return entry.targets.length; });
    }

    function preferred(items) {
      return items.filter(function (item) { return item.getAttribute('aria-pressed') === 'true'; })[0] || items[0] || null;
    }

    function entryFocus() {
      var rows = entries();
      return rows.length ? preferred(rows[0].targets) : null;
    }

    function center(rect, axis) { return axis === 'x' ? rect.left + rect.width / 2 : rect.top + rect.height / 2; }

    // Controls may wrap at smaller TV viewports or when translated. Compare
    // geometry only within the current settings item, not the whole page.
    function within(items, current, direction) {
      var from = current.getBoundingClientRect();
      var x = center(from, 'x'), y = center(from, 'y');
      var vertical = direction === 'up' || direction === 'down';
      var best = null, score = Infinity;
      items.forEach(function (node) {
        if (node === current) return;
        var rect = node.getBoundingClientRect();
        var deltaX = center(rect, 'x') - x;
        var deltaY = center(rect, 'y') - y;
        var primary = vertical ? deltaY : deltaX;
        if (direction === 'up' || direction === 'left') primary = -primary;
        if (primary <= (vertical ? 16 : 8) || !vertical && Math.abs(deltaY) > 16) return;
        var distance = primary * 100 + Math.abs(vertical ? deltaX : deltaY);
        if (distance < score) { score = distance; best = node; }
      });
      return best;
    }

    function scrollEdge(direction) {
      content.scrollTop = direction === 'up' ? 0 : Math.max(0, content.scrollHeight - content.clientHeight);
    }

    // A visible button is not sufficient at the endpoints: the first card's
    // heading/status above its button and the last card's trailing text may
    // still be clipped. Reveal the actual category edge when the focused
    // control can remain visible; otherwise an extra boundary key can read it.
    function revealEdge(node) {
      var card = cardOf(node);
      if (!card) return;
      var rows = entries();
      if (!rows.length || !content.clientHeight) return;
      var targetsInCard = targets(card);
      var first = rows[0].card === card && !within(targetsInCard, node, 'up');
      var last = rows[rows.length - 1].card === card && !within(targetsInCard, node, 'down');
      if (!first && !last) return;
      var portTop = content.getBoundingClientRect().top + (content.clientTop || 0);
      var portBottom = portTop + content.clientHeight;
      var rect = node.getBoundingClientRect();
      var current = content.scrollTop;
      var max = Math.max(0, content.scrollHeight - content.clientHeight);
      if (first && rect.top + current >= portTop && rect.bottom + current <= portBottom - 6) scrollEdge('up');
      else if (last && rect.top + current - max >= portTop + 6 && rect.bottom + current - max <= portBottom) scrollEdge('down');
    }

    function move(current, direction, sidebar) {
      var index = buttons.indexOf(current);
      if (index >= 0) {
        if (direction === 'left') return sidebar;
        if (direction === 'right') {
          prepareFocus(current);
          return entryFocus();
        }
        return buttons[index + (direction === 'up' ? -1 : 1)] || null;
      }
      var card = cardOf(current);
      if (!card) return null;
      // Keep the existing webOS release-note scrolling semantics.
      if (current.classList.contains('webos-update-notes')) {
        if (direction === 'left' || direction === 'up' && current.scrollTop <= 1) return preferred(targets(card).filter(function (node) { return node !== current; })) || selected();
        if (direction === 'up' || direction === 'down') {
          current.scrollTop += (direction === 'up' ? -1 : 1) * Math.max(80, Math.floor(current.clientHeight * 0.65));
          return current;
        }
        return null;
      }
      var same = within(targets(card), current, direction);
      if (same) return same;
      if (direction === 'left') return selected();
      if (direction === 'right') return null;
      var rows = entries();
      for (var i = 0; i < rows.length; i++) {
        if (rows[i].card !== card) continue;
        var next = rows[i + (direction === 'up' ? -1 : 1)];
        if (next) return preferred(next.targets);
        // No next focusable control; scroll to the category edge rather than
        // consuming the key while non-interactive content is still clipped.
        scrollEdge(direction);
        return null;
      }
      return null;
    }

    function backTarget(current) {
      return cardOf(current) ? selected() : null;
    }

    page.classList.add('is-grouped');
    select('interface');
    buttons.forEach(function (button) {
      button.addEventListener('focus', function () { prepareFocus(button); });
      button.addEventListener('click', function (event) {
        prepareFocus(button);
        // Desktop pointer clicks keep focus in the category rail and leave
        // the right pane at its top for natural wheel/trackpad browsing.
        // Synthetic/keyboard confirmation still enters the selected option.
        if (options.desktop && event && event.detail > 0) return;
        // A focused category is a browsing location, not a setting change.
        // Right enters its options; confirmation on the category does too.
        var target = entryFocus();
        if (target) options.focus(target);
        else options.focus(button);
      });
    });

    return {
      select: select, selected: selected, prepareFocus: prepareFocus, revealEdge: revealEdge,
      contains: function (node) { return !!(node && page.contains(node)); },
      move: move, backTarget: backTarget
    };
  }

  var api = { create: create };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.HongguoSettingsNavigation = api;
}(this));
