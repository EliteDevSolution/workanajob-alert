(function () {
  'use strict';

  const $ = function (id) { return document.getElementById(id); };
  const ext = typeof chrome !== 'undefined' && chrome.storage && chrome.runtime && chrome.runtime.id;
  let bag = { settings: null, state: null, live: null };
  let toastTimer = null;

  function ago(ts) {
    if (!ts) return '—';
    const seconds = Math.max(0, Math.round((Date.now() - ts) / 1000));
    if (seconds < 5) return 'just now';
    if (seconds < 60) return seconds + 's ago';
    const minutes = Math.round(seconds / 60);
    if (minutes < 60) return minutes + 'm ago';
    const hours = Math.round(minutes / 60);
    if (hours < 24) return hours + 'h ago';
    return Math.round(hours / 24) + 'd ago';
  }

  function showToast(text) {
    const toast = $('toast');
    toast.hidden = false;
    toast.textContent = text;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toast.hidden = true; }, 1600);
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
    } catch (err) {
      const area = document.createElement('textarea');
      area.value = text;
      document.body.appendChild(area);
      area.select();
      document.execCommand('copy');
      area.remove();
    }
  }

  function renderTimes() {
    document.querySelectorAll('[data-at]').forEach(function (node) {
      node.textContent = ago(Number(node.getAttribute('data-at')));
    });
    const stats = (bag.state && bag.state.stats) || {};
    $('lastCheck').textContent = stats.lastCheck ? ago(stats.lastCheck) : '—';
  }

  function connected() {
    const at = bag.live && bag.live.at;
    const last = bag.state && bag.state.stats && bag.state.stats.lastCheck;
    const fresh = Math.max(at || 0, last || 0);
    const poll = ((bag.settings && bag.settings.pollSeconds) || 15) * 1000;
    return fresh && Date.now() - fresh < Math.max(45000, poll * 3);
  }

  function render() {
    const settings = bag.settings || WorkanaSettings.normalize(null);
    const state = bag.state || {};
    const stats = state.stats || {};
    const on = !!settings.enabled;
    $('toggle').textContent = on ? 'On' : 'Paused';
    $('toggle').classList.toggle('on', on);
    $('toggle').setAttribute('aria-pressed', on ? 'true' : 'false');

    const dot = $('dot');
    const status = $('statusText');
    dot.className = 'dot';
    if (!on) {
      status.textContent = 'Paused';
      dot.classList.add('off');
    } else if (stats.drafting) {
      status.textContent = 'Drafting a proposal';
      dot.classList.add('live');
    } else if (!connected()) {
      status.textContent = settings.keepTab ? 'Opening Workana' : 'Waiting for a Workana tab';
      dot.classList.add('wait');
    } else if (stats.level === 'error' && /Workana|security|timed out|jobs list/i.test(stats.message || '')) {
      status.textContent = 'Check failed';
      dot.classList.add('bad');
    } else {
      status.textContent = 'Live';
      dot.classList.add('live');
    }

    const day = (function () {
      const date = new Date();
      return date.getFullYear() + '-' + (date.getMonth() + 1) + '-' + date.getDate();
    })();
    $('sentToday').textContent = String(stats.day === day ? (stats.sentToday || 0) : 0);
    $('visible').textContent = String(stats.visible || 0);
    $('drafting').hidden = !stats.drafting;
    $('drafting').textContent = stats.drafting ? 'Drafting: ' + stats.drafting : '';

    const hints = [];
    if (!settings.telegramToken || !settings.telegramChatId) hints.push('Add your Telegram bot in Settings to get jobs on your phone.');
    if (!settings.openaiKey) hints.push('Add an OpenAI key in Settings, then click Generate proposal on a job.');
    const banner = $('banner');
    if (stats.level === 'error' && stats.message) {
      banner.hidden = false;
      banner.className = 'banner error';
      banner.textContent = stats.message;
    } else if (stats.level === 'info' && stats.message) {
      banner.hidden = false;
      banner.className = 'banner info';
      banner.textContent = stats.message;
    } else if (hints.length) {
      banner.hidden = false;
      banner.className = 'banner';
      banner.textContent = hints.join(' ');
    } else {
      banner.hidden = true;
      banner.textContent = '';
    }

    const list = $('list');
    list.replaceChildren();
    const alerts = state.alerts || [];
    $('empty').hidden = alerts.length > 0;
    alerts.forEach(function (alert) {
      list.appendChild(renderCard(alert, stats));
    });
    renderTimes();
  }

  function renderCard(alert, stats) {
    const card = document.createElement('article');
    card.className = 'card';

    const title = document.createElement('h3');
    title.textContent = alert.title || 'Workana job';
    card.appendChild(title);

    const meta = document.createElement('p');
    meta.className = 'meta';
    const bits = [];
    if (alert.budget) bits.push(alert.budget);
    if (alert.bids != null) bits.push(alert.bids + ' bids');
    if (alert.country) bits.push(alert.country);
    meta.textContent = bits.join(' · ');
    card.appendChild(meta);

    const when = document.createElement('p');
    when.className = 'when';
    const detected = document.createElement('span');
    detected.dataset.at = String(alert.at || '');
    when.append('Detected ');
    when.appendChild(detected);
    if (alert.published) when.append(' · Posted ' + alert.published);
    card.appendChild(when);

    if (alert.bid) {
      const bid = document.createElement('p');
      bid.className = 'bid';
      bid.textContent = alert.bid;
      card.appendChild(bid);
    }
    if (alert.draftError) {
      const err = document.createElement('p');
      err.className = 'card-error';
      err.textContent = alert.draftError;
      card.appendChild(err);
    }
    if (alert.telegramError) {
      const err = document.createElement('p');
      err.className = 'card-error';
      err.textContent = alert.telegramError;
      card.appendChild(err);
    }

    const actions = document.createElement('div');
    actions.className = 'actions';
    const busy = !!(stats && stats.drafting && stats.drafting === alert.title);
    const generate = document.createElement('button');
    generate.type = 'button';
    generate.className = 'primary';
    generate.textContent = busy ? 'Generating…' : (alert.bid ? 'Generate again' : 'Generate proposal');
    generate.disabled = busy;
    generate.addEventListener('click', function () {
      generate.disabled = true;
      generate.textContent = 'Generating…';
      chrome.runtime.sendMessage({ type: 'GENERATE', id: alert.id }, function (res) {
        void chrome.runtime.lastError;
        if (res && res.ok) showToast('Proposal ready');
        else showToast((res && res.error) || 'Could not generate the proposal');
      });
    });
    actions.appendChild(generate);
    if (alert.bid) {
      const copy = document.createElement('button');
      copy.type = 'button';
      copy.textContent = 'Copy';
      copy.addEventListener('click', function () {
        copyText(alert.bid).then(function () { showToast('Proposal copied'); });
      });
      actions.appendChild(copy);
    }
    const open = document.createElement('button');
    open.type = 'button';
    open.textContent = 'Open';
    open.addEventListener('click', function () {
      if (alert.url) chrome.tabs.create({ url: alert.url });
    });
    actions.appendChild(open);
    if (alert.telegramError) {
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.textContent = 'Send again';
      retry.addEventListener('click', function () {
        retry.disabled = true;
        chrome.runtime.sendMessage({ type: 'RETRY', id: alert.id }, function (res) {
          void chrome.runtime.lastError;
          retry.disabled = false;
          showToast(res && res.ok ? 'Sent again' : ((res && res.error) || 'Could not send'));
        });
      });
      actions.appendChild(retry);
    }
    card.appendChild(actions);
    return card;
  }

  function send(message) {
    return new Promise(function (resolve) {
      chrome.runtime.sendMessage(message, function (response) {
        void chrome.runtime.lastError;
        resolve(response || null);
      });
    });
  }

  async function refresh() {
    bag = await chrome.storage.local.get(['settings', 'state', 'live']);
    bag.settings = WorkanaSettings.normalize(bag.settings);
    render();
  }

  if (!ext) return;

  $('toggle').addEventListener('click', async function () {
    const current = await chrome.storage.local.get('settings');
    const settings = WorkanaSettings.normalize(current.settings);
    settings.enabled = !settings.enabled;
    await chrome.storage.local.set({ settings: settings });
    send({ type: 'WATCH_CHANGED' });
  });

  $('check').addEventListener('click', function () {
    $('statusText').textContent = 'Checking';
    send({ type: 'CHECK_NOW' }).then(function (res) {
      if (res && res.detail) showToast(res.detail);
      if (res && res.error) showToast(res.error);
    });
  });

  $('open').addEventListener('click', function () {
    const url = (bag.settings && bag.settings.searchUrls && bag.settings.searchUrls[0]) || WorkanaSettings.DEFAULT_SEARCH;
    chrome.tabs.create({ url: url });
  });

  $('settings').addEventListener('click', function () {
    chrome.runtime.openOptionsPage();
  });

  chrome.storage.onChanged.addListener(function (changes, area) {
    if (area !== 'local') return;
    if (changes.settings) bag.settings = WorkanaSettings.normalize(changes.settings.newValue);
    if (changes.state) bag.state = changes.state.newValue || {};
    if (changes.live) bag.live = changes.live.newValue || null;
    render();
  });

  refresh();
  send({ type: 'MARK_READ' });
  setInterval(renderTimes, 1000);
})();
