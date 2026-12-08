(function () {
  'use strict';

  const $ = function (id) { return document.getElementById(id); };
  const ext = typeof chrome !== 'undefined' && chrome.storage && chrome.runtime && chrome.runtime.id;
  const fields = [
    'enabled', 'keepTab', 'followTab', 'showPill', 'fetchDetails', 'desktopNotify', 'catchUp',
    'pollSeconds', 'minFit', 'searchUrls', 'includeKeywords', 'excludeKeywords',
    'maxBids', 'minBudget', 'maxBudget', 'maxAgeMinutes',
    'telegramToken', 'telegramChatId', 'openaiKey', 'openaiModel', 'proposalLanguage',
    'name', 'headline', 'skills', 'experience', 'rate', 'portfolio', 'languages', 'notes'
  ];
  const checks = ['enabled', 'keepTab', 'followTab', 'showPill', 'fetchDetails', 'desktopNotify', 'catchUp'];
  const profileKeys = ['name', 'headline', 'skills', 'experience', 'rate', 'portfolio', 'languages', 'notes'];

  function note(id, text, kind) {
    const node = $(id);
    node.textContent = text;
    node.className = 'hint' + (kind ? ' ' + kind : '');
  }

  function setStatus(text, kind) {
    const node = $('status');
    node.textContent = text;
    node.style.color = kind === 'bad' ? '#8c3d3d' : kind === 'good' ? '#0c7a52' : '';
  }

  function fill(settings) {
    checks.forEach(function (key) { $(key).checked = !!settings[key]; });
    $('pollSeconds').value = String(settings.pollSeconds || 15);
    $('minFit').value = settings.minFit || 'any';
    $('searchUrls').value = (settings.searchUrls || []).join('\n');
    $('includeKeywords').value = settings.includeKeywords || '';
    $('excludeKeywords').value = settings.excludeKeywords || '';
    $('maxBids').value = settings.maxBids || '';
    $('minBudget').value = settings.minBudget || '';
    $('maxBudget').value = settings.maxBudget || '';
    $('maxAgeMinutes').value = settings.maxAgeMinutes || '';
    $('telegramToken').value = settings.telegramToken || '';
    $('telegramChatId').value = settings.telegramChatId || '';
    $('openaiKey').value = settings.openaiKey || '';
    $('openaiModel').value = settings.openaiModel || 'gpt-4o-mini';
    $('proposalLanguage').value = settings.proposalLanguage || 'match';
    profileKeys.forEach(function (key) {
      $(key).value = (settings.profile && settings.profile[key]) || '';
    });
  }

  function collect() {
    const profile = {};
    profileKeys.forEach(function (key) { profile[key] = $(key).value; });
    let searchUrls = [];
    const rawUrls = $('searchUrls').value.trim();
    if (rawUrls) searchUrls = WorkanaSettings.searchUrlsFromText(rawUrls);
    return WorkanaSettings.normalize({
      enabled: $('enabled').checked,
      keepTab: $('keepTab').checked,
      followTab: $('followTab').checked,
      showPill: $('showPill').checked,
      fetchDetails: $('fetchDetails').checked,
      desktopNotify: $('desktopNotify').checked,
      catchUp: $('catchUp').checked,
      pollSeconds: $('pollSeconds').value,
      minFit: $('minFit').value,
      searchUrls: searchUrls,
      includeKeywords: $('includeKeywords').value,
      excludeKeywords: $('excludeKeywords').value,
      maxBids: $('maxBids').value,
      minBudget: $('minBudget').value,
      maxBudget: $('maxBudget').value,
      maxAgeMinutes: $('maxAgeMinutes').value,
      telegramToken: $('telegramToken').value,
      telegramChatId: $('telegramChatId').value,
      openaiKey: $('openaiKey').value,
      openaiModel: $('openaiModel').value,
      proposalLanguage: $('proposalLanguage').value,
      profile: profile
    });
  }

  function send(message) {
    return new Promise(function (resolve) {
      chrome.runtime.sendMessage(message, function (response) {
        const err = chrome.runtime.lastError;
        if (err) resolve({ ok: false, error: err.message });
        else resolve(response || { ok: false, error: 'No response from the extension.' });
      });
    });
  }

  document.querySelectorAll('[data-show]').forEach(function (button) {
    button.addEventListener('click', function () {
      const input = $(button.getAttribute('data-show'));
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      button.textContent = show ? 'Hide' : 'Show';
    });
  });

  if (!ext) {
    setStatus('Open this page from the extension to save keys.');
    return;
  }

  $('form').addEventListener('submit', async function (event) {
    event.preventDefault();
    try {
      const settings = collect();
      await chrome.storage.local.set({ settings: settings });
      fill(settings);
      setStatus('Saved.', 'good');
      send({ type: 'WATCH_CHANGED' });
    } catch (err) {
      setStatus(err.message || 'Could not save.', 'bad');
    }
  });

  $('detect').addEventListener('click', async function () {
    note('telegramNote', 'Looking for a chat…');
    const res = await send({ type: 'DETECT_CHAT', token: $('telegramToken').value.trim() });
    if (!res.ok) {
      note('telegramNote', res.error || 'Could not detect a chat.', 'bad');
      return;
    }
    $('telegramChatId').value = res.chatId;
    note('telegramNote', 'Found ' + res.name + '. Chat id ' + res.chatId + '. Click Save to keep it.', 'good');
  });

  $('testTelegram').addEventListener('click', async function () {
    note('telegramNote', 'Sending…');
    const res = await send({
      type: 'TEST_TELEGRAM',
      token: $('telegramToken').value.trim(),
      chatId: $('telegramChatId').value.trim()
    });
    note('telegramNote', res.ok ? (res.detail || 'Test sent.') : (res.error || 'Test failed.'), res.ok ? 'good' : 'bad');
  });

  $('testOpenAI').addEventListener('click', async function () {
    note('openaiNote', 'Contacting OpenAI…');
    const res = await send({
      type: 'TEST_OPENAI',
      key: $('openaiKey').value.trim(),
      model: $('openaiModel').value.trim() || 'gpt-4o-mini'
    });
    note('openaiNote', res.ok ? (res.detail || 'Key works.') : (res.error || 'Test failed.'), res.ok ? 'good' : 'bad');
  });

  $('reset').addEventListener('click', async function () {
    if (!confirm('Forget jobs already seen? The next check memorizes the current page and will not alert those jobs.')) return;
    const res = await send({ type: 'RESET_SEEN' });
    setStatus(res && res.ok ? 'Listed jobs forgotten. The next check starts clean.' : 'Could not reset.', res && res.ok ? 'good' : 'bad');
  });

  chrome.storage.onChanged.addListener(function (changes, area) {
    if (area === 'local' && changes.settings && document.activeElement && document.activeElement.tagName === 'BODY') {
      fill(WorkanaSettings.normalize(changes.settings.newValue));
    }
  });

  chrome.storage.local.get('settings').then(function (bag) {
    const settings = WorkanaSettings.normalize(bag.settings);
    fill(settings);
    setStatus(bag.settings ? 'Saved settings loaded.' : 'Save once so the watch uses this profile.');
  });
})();
