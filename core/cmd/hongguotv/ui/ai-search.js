(function () {
  'use strict';

  var button = document.getElementById('search-ai');
  var input = document.getElementById('search-input');
  var results = document.getElementById('search-results');
  var resultTitle = document.getElementById('search-result-title');
  var resultCount = document.getElementById('search-result-count');
  var status = document.getElementById('ai-search-status');
  var filters = document.getElementById('filter-panel');
  var discovery = document.getElementById('search-discovery');
  var suggestions = document.getElementById('search-suggestions');
  var modal = document.getElementById('ai-search-modal');
  var aiInput = document.getElementById('ai-search-input');
  var aiSubmit = document.getElementById('ai-search-submit');
  var aiCancel = document.getElementById('ai-search-cancel');
  var modalNote = document.getElementById('ai-search-modal-note');
  if (!button || !input || !results || !resultTitle || !resultCount || !status || !modal || !aiInput || !aiSubmit || !aiCancel || !modalNote) return;

  var generation = 0;
  function text(value) {
    return String(value == null ? '' : value);
  }

  function uiText(key, fallback, params) {
    return window.HongguoI18n && typeof window.HongguoI18n.t === 'function'
      ? window.HongguoI18n.t(key, params, fallback)
      : (fallback === undefined ? key : fallback);
  }

  function aiLabel() {
    return uiText('search.aiLabel', 'AI 搜剧');
  }

  function setStatus(kicker, summary, note, showReset) {
    status.classList.remove('is-hidden');
    status.innerHTML = '';
    var copy = document.createElement('div');
    copy.className = 'ai-search-copy';
    var label = document.createElement('span');
    label.className = 'ai-search-kicker';
    label.textContent = kicker;
    var line = document.createElement('span');
    line.className = 'ai-search-summary';
    line.textContent = summary;
    var help = document.createElement('span');
    help.className = 'ai-search-note';
    help.textContent = note;
    copy.appendChild(label);
    copy.appendChild(line);
    copy.appendChild(help);
    status.appendChild(copy);
    if (showReset) {
      var reset = document.createElement('button');
      reset.type = 'button';
      reset.className = 'ai-search-reset search-action';
      reset.dataset.action = 'search-ai-reset';
      reset.dataset.focus = 'search-ai-reset';
      if (window.HongguoActionIcons) window.HongguoActionIcons.set(reset, uiText('search.aiBackToNormal', '返回普通搜索'), 'icon-back', 'search.aiBackToNormal');
      else reset.textContent = uiText('search.aiBackToNormal', '返回普通搜索');
      reset.addEventListener('click', resetSearch);
      status.appendChild(reset);
    }
  }

  function coverURL(item) {
    return text(item && (item.cover || item.cover_fallback));
  }

  function renderResults(query, data) {
    var items = Array.isArray(data && data.items) ? data.items : [];
    results.innerHTML = '';
    items.forEach(function (item) {
      if (!item || !item.series_id || !item.title) return;
      var card = document.createElement('button');
      card.type = 'button';
      card.className = 'search-result-card ai-search-result-card';
      card.dataset.seriesId = item.series_id;
      card.dataset.focus = 'search-result-' + item.series_id;
      card.setAttribute('aria-label', item.title + (item.reason ? '，' + item.reason : ''));
      var image = document.createElement('img');
      image.className = 'search-result-card-image';
      image.loading = 'lazy';
      image.alt = item.title;
      image.src = coverURL(item);
      image.onerror = function () {
        if (item.cover_fallback && image.src !== item.cover_fallback) image.src = item.cover_fallback;
      };
      var title = document.createElement('span');
      title.className = 'search-result-card-title';
      title.textContent = item.title;
      var meta = document.createElement('span');
      meta.className = 'search-result-card-meta';
      var count = Number(item.episode_count) > 0
        ? uiText('search.aiEpisodeCount', ' · {count} 集', { count: item.episode_count })
        : '';
      meta.textContent = uiText('search.aiMatched', '按剧情匹配') + count;
      var reason = document.createElement('span');
      reason.className = 'ai-search-result-reason';
      reason.textContent = item.reason || (Array.isArray(item.tags) ? item.tags.join(' · ') : '');
      var artwork = document.createElement('span'); artwork.className = 'drama-poster';
      artwork.appendChild(image); card.appendChild(artwork);
      card.appendChild(title);
      card.appendChild(meta);
      card.appendChild(reason);
      card.addEventListener('click', function () {
        if (window.HongguoTVSearch && typeof window.HongguoTVSearch.start === 'function') {
          window.HongguoTVSearch.start(item, card);
        } else {
          showNotice(uiText('search.aiPlaybackUnavailable', '播放入口尚未准备好，请稍后再试'));
        }
      });
      card.addEventListener('focus', function () {
        try { card.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch (ignore) { card.scrollIntoView(false); }
      });
      results.appendChild(card);
    });
    resultTitle.textContent = aiLabel();
    resultCount.textContent = items.length
      ? uiText('search.aiResultCount', '已为“{query}”匹配 {count} 部', { query: query, count: items.length })
      : uiText('search.aiNoResults', '没有找到可播放的剧集');
  }

  function showNotice(message) {
    var notice = document.getElementById('action-notice');
    if (!notice) return;
    notice.textContent = message;
    notice.classList.remove('is-hidden');
    setTimeout(function () { notice.classList.add('is-hidden'); }, 2600);
  }

  function focusElement(element) {
    if (window.HongguoTVSearch && typeof window.HongguoTVSearch.focus === 'function') window.HongguoTVSearch.focus(element);
    else if (element) element.focus();
  }

  function setModalNote(message, error) {
    modalNote.textContent = message;
    modalNote.classList.toggle('is-error', !!error);
  }

  function openModal() {
    modal.classList.remove('is-hidden');
    modal.setAttribute('aria-hidden', 'false');
    aiInput.value = '';
    setModalNote(uiText('search.aiModalNote', '输入剧情后点击“开始搜剧”'), false);
    focusElement(aiInput);
  }

  function closeModal(restoreFocus) {
    modal.classList.add('is-hidden');
    modal.setAttribute('aria-hidden', 'true');
    if (restoreFocus) focusElement(button);
  }

  function submitModal() {
    var query = aiInput.value.trim();
    if (!query) {
      setModalNote(uiText('search.aiInputRequired', '请先描述你想看的剧情、人物或设定。'), true);
      focusElement(aiInput);
      return;
    }
    closeModal(true);
    runSearch(query);
  }

  function runSearch(query) {
    query = text(query == null ? '' : query).trim();
    if (!query) {
      setStatus(aiLabel(), uiText('search.aiEmptySummary', '先描述你想看的剧情'), uiText('search.aiExample', '例如：女主重生后回到婚礼当天，决定改变命运。'), true);
      return;
    }
    var token = ++generation;
    if (window.HongguoTVSearch && typeof window.HongguoTVSearch.cancelNormalSearch === 'function') {
      window.HongguoTVSearch.cancelNormalSearch();
    }
    if (window.HongguoTVSearch && typeof window.HongguoTVSearch.hideSearchDiscovery === 'function') {
      window.HongguoTVSearch.hideSearchDiscovery();
    }
    if (suggestions) {
      suggestions.classList.add('is-hidden');
      suggestions.innerHTML = '';
      input.setAttribute('aria-expanded', 'false');
    }
    if (filters) filters.classList.add('is-hidden');
    if (discovery) discovery.classList.add('is-hidden');
    results.innerHTML = '';
    resultTitle.textContent = aiLabel();
    resultCount.textContent = '';
    setStatus(aiLabel(), uiText('search.aiUnderstanding', '正在理解你的剧情描述…'), uiText('search.aiSourceNote', '结果来自红果 AI 搜剧接口，失败时可返回普通搜索。'), false);
    fetch('/api/v1/ai-search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: query })
    }).then(function (response) {
      return response.json().then(function (body) {
        if (!response.ok || !body || body.ok !== true) throw new Error(body && body.error || uiText('search.aiUnavailable', 'AI 搜剧暂时不可用'));
        return body.data || {};
      });
    }).then(function (data) {
      if (token !== generation) return;
      var count = Array.isArray(data.items) ? data.items.length : 0;
      if (!count) {
        setStatus(aiLabel(), uiText('search.aiNoPlayable', '暂时没有匹配到可播放的剧集'), uiText('search.aiNoPlayableNote', '可以换一种剧情描述，或返回普通搜索。'), true);
        resultTitle.textContent = aiLabel();
        resultCount.textContent = '';
        return;
      }
      setStatus(aiLabel(), data.summary || uiText('search.aiDefaultSummary', '已根据你的描述整理出匹配剧单'), uiText('search.aiPlaybackNote', '点击剧集即可进入现有播放流程，不会改变普通搜索和播放解析。'), true);
      renderResults(query, data);
      var first = results.querySelector('.ai-search-result-card');
      if (first) first.focus();
    }).catch(function (error) {
      if (token !== generation) return;
      setStatus(aiLabel() + ' · ' + uiText('search.aiUnavailable', '暂时不可用'), uiText('search.aiUnavailableSummary', '这次没有拿到 AI 推荐结果'), text(error && error.message) || uiText('common.retry', '请稍后重试'), true);
      results.innerHTML = '';
      resultTitle.textContent = aiLabel();
      resultCount.textContent = '';
    });
  }

  function resetSearch() {
    generation++;
    status.classList.add('is-hidden');
    status.innerHTML = '';
    resultTitle.textContent = uiText('search.allDrama', '全部短剧');
    resultCount.textContent = '';
    results.innerHTML = '';
    if (filters) filters.classList.remove('is-hidden');
    if (discovery) discovery.classList.remove('is-hidden');
    if (window.HongguoTVSearch && typeof window.HongguoTVSearch.showSearchDiscovery === 'function') {
      window.HongguoTVSearch.showSearchDiscovery();
    }
    input.focus();
  }

  input.addEventListener('input', function () {
    if (!status.classList.contains('is-hidden')) resetSearch();
  });
  aiSubmit.addEventListener('click', submitModal);
  aiCancel.addEventListener('click', function () { closeModal(true); });
  document.querySelectorAll('[data-action="search-submit"], [data-action="search-browse"]').forEach(function (item) {
    item.addEventListener('click', resetSearch);
  });
  window.HongguoAiSearch = {
    open: openModal,
    close: function () { closeModal(true); },
    submit: submitModal,
    run: runSearch,
    reset: resetSearch
  };
}());
