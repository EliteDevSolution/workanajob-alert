(function () {
  'use strict';

  if (globalThis.__wjJobBot) return;
  globalThis.__wjJobBot = true;

  const DEFAULT_SEARCH = 'https://www.workana.com/jobs?language=en';
  let settings = WorkanaSettings.normalize(null);
  let state = {};
  let timer = null;
  let lastPoll = 0;
  let isLeader = false;
  let polling = false;

  const host = document.createElement('div');
  host.id = 'workana-job-bot-pill';
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = [
    '<style>',
    ':host{position:fixed;left:16px;bottom:16px;z-index:2147483646;}',
    'button{display:flex;align-items:center;gap:8px;',
    'padding:8px 12px;border:0;border-radius:999px;background:#0e5c56;color:#f6f3ec;',
    'font:600 12px/1 Segoe UI,sans-serif;letter-spacing:.01em;cursor:pointer;',
    'box-shadow:0 8px 24px rgba(14,40,36,.28);}',
    'button:hover{background:#12786f;}',
    'i{width:8px;height:8px;border-radius:50%;background:#8ee0c2;display:block;box-shadow:0 0 0 0 rgba(142,224,194,.7);}',
    'button.bad i{background:#f0b429;box-shadow:none;}',
    'button.wait i{background:#d7c7a4;box-shadow:none;}',
    'button.live i{animation:pulse 1.8s ease-out infinite;}',
    '@keyframes pulse{70%{box-shadow:0 0 0 7px rgba(142,224,194,0);}100%{box-shadow:0 0 0 0 rgba(142,224,194,0);}}',
    '@media (prefers-reduced-motion: reduce){button.live i{animation:none;}}',
    '</style>',
    '<button type="button" title="Workana Job Bot settings"><i></i><span>Job Bot</span><b>Live</b></button>'
  ].join('');
  const button = shadow.querySelector('button');
  const label = shadow.querySelector('b');
  document.documentElement.appendChild(host);
  button.addEventListener('click', function () {
    chrome.runtime.openOptionsPage();
  });

  function alive() {
    try { return !!chrome.runtime.id; } catch (err) { return false; }
  }

  function send(message) {
    return new Promise(function (resolve) {
      if (!alive()) return resolve(null);
      try {
        chrome.runtime.sendMessage(message, function (response) {
          void chrome.runtime.lastError;
          resolve(response || null);
        });
      } catch (err) {
        resolve(null);
      }
    });
  }

  function renderPill() {
    const stats = state.stats || {};
    if (!settings.showPill || !settings.enabled) {
      host.style.display = 'none';
      return;
    }
    host.style.display = '';
    button.className = '';
    if (!alive()) {
      label.textContent = 'Reload page';
      button.className = 'bad';
      return;
    }
    if (stats.drafting) {
      label.textContent = 'Drafting';
      button.className = 'live';
      return;
    }
    const note = stats.message || stats.lastError || '';
    if (stats.level === 'error' && /Workana|security|timed out|jobs list|returned/i.test(note)) {
      label.textContent = 'Check failed';
      button.className = 'bad';
      return;
    }
    label.textContent = 'Live';
    button.className = 'live';
  }

  async function fetchResponse(url, headers) {
    const ctrl = new AbortController();
    const timerId = setTimeout(function () { ctrl.abort(); }, 20000);
    try {
      const res = await fetch(url, {
        credentials: 'include',
        cache: 'no-store',
        redirect: 'follow',
        signal: ctrl.signal,
        headers: headers
      });
      if (!res.ok) throw new Error('Workana returned ' + res.status);
      return res;
    } catch (err) {
      if (err && err.name === 'AbortError') throw new Error('The Workana check timed out. Refresh the tab.');
      if (/failed to fetch/i.test(err && err.message)) throw new Error('Could not reach Workana. Refresh that tab if a security check is showing.');
      throw err;
    } finally {
      clearTimeout(timerId);
    }
  }

  function fetchText(url) {
    return fetchResponse(url, { accept: 'text/html,application/xhtml+xml' }).then(function (res) {
      return res.text();
    });
  }

  async function fetchListing(url) {
    const res = await fetchResponse(url, {
      accept: 'application/json, text/plain, */*',
      'x-requested-with': 'XMLHttpRequest'
    });
    const type = (res.headers.get('content-type') || '').toLowerCase();
    const text = await res.text();
    if (type.indexOf('json') !== -1 || /^\s*[\[{]/.test(text)) {
      try {
        return WorkanaParse.parseListingJson(JSON.parse(text));
      } catch (err) {
        throw new Error('Workana returned unreadable JSON.');
      }
    }
    return WorkanaParse.parseListing(text);
  }

  function pollUrls() {
    const urls = (settings.searchUrls || []).slice();
    if (settings.followTab && WorkanaParse.isJobsUrl(location.href)) urls.unshift(location.href);
    const unique = [];
    urls.forEach(function (url) {
      const canonical = WorkanaParse.canonicalUrl(url);
      if (canonical && WorkanaParse.isJobsUrl(canonical) && unique.indexOf(canonical) === -1) unique.push(canonical);
    });
    if (!unique.length) unique.push(DEFAULT_SEARCH);
    return unique.slice(0, 5);
  }

  async function poll(force) {
    if (!alive()) {
      renderPill();
      return;
    }
    if (!settings.enabled) return;
    const claim = await send({ type: 'CLAIM_LEADER', force: !!force });
    isLeader = !!(force || (claim && claim.leader));
    if (!isLeader) return;
    const wait = force ? 3000 : Math.max(5000, (settings.pollSeconds || 15) * 750);
    if (Date.now() - lastPoll < wait) return;
    if (polling) return;
    polling = true;
    lastPoll = Date.now();
    const errors = [];
    let successes = 0;
    try {
      await send({ type: 'HEARTBEAT' });
      const urls = pollUrls();
      for (let i = 0; i < urls.length; i++) {
        try {
          const parsed = await fetchListing(urls[i]);
          if (!parsed.hasList) {
            errors.push('Workana did not return the jobs list. Refresh the tab if a security check is showing.');
            continue;
          }
          successes += 1;
          await send({ type: 'JOBS_SNAPSHOT', url: urls[i], parsed: parsed });
        } catch (err) {
          errors.push(err.message || String(err));
        }
      }
      if (!successes) {
        await send({ type: 'WATCH_ERROR', error: errors[0] || 'Workana check failed' });
      }
    } finally {
      polling = false;
    }
  }

  function arm() {
    clearTimeout(timer);
    const ms = isLeader ? Math.max(10000, (settings.pollSeconds || 15) * 1000) : 20000;
    timer = setTimeout(function () {
      poll(false).finally(arm);
    }, ms);
  }

  chrome.runtime.onMessage.addListener(function (msg, _sender, sendResponse) {
    if (!msg || !msg.type) return;
    if (msg.type === 'POLL_NOW') {
      poll(true).then(function () { sendResponse({ ok: true }); }).catch(function (err) {
        sendResponse({ ok: false, error: err.message });
      });
      return true;
    }
    if (msg.type === 'FETCH_DETAIL') {
      if (!WorkanaParse.isJobUrl(msg.url)) {
        sendResponse({ ok: false, error: 'Bad job link' });
        return;
      }
      fetchText(msg.url).then(function (html) {
        sendResponse({ ok: true, detail: WorkanaParse.parseDetail(html) });
      }).catch(function (err) {
        sendResponse({ ok: false, error: err.message });
      });
      return true;
    }
  });

  chrome.storage.onChanged.addListener(function (changes, area) {
    if (area !== 'local') return;
    if (changes.settings) settings = WorkanaSettings.normalize(changes.settings.newValue);
    if (changes.state) state = changes.state.newValue || {};
    renderPill();
    if (changes.settings) arm();
  });

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && settings.enabled) poll(false);
  });

  const projects = document.querySelector('#projects');
  if (projects) {
    let queued = false;
    const observer = new MutationObserver(function () {
      if (queued || !isLeader) return;
      queued = true;
      setTimeout(function () {
        queued = false;
        poll(false);
      }, 3000);
    });
    observer.observe(projects, { childList: true });
  }

  chrome.storage.local.get(['settings', 'state']).then(function (bag) {
    settings = WorkanaSettings.normalize(bag.settings);
    state = bag.state || {};
    renderPill();
    poll(false).finally(arm);
  });
})();
