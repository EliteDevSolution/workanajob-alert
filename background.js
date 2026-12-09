importScripts(
  'lib/parse.js',
  'lib/settings.js',
  'lib/draft.js',
  'lib/telegram.js'
);

const DEFAULT_SEARCH = WorkanaSettings.DEFAULT_SEARCH;

let queue = Promise.resolve();
let leaderId = null;

function enqueue(task) {
  const run = queue.then(task, task);
  queue = run.then(function () {}, function () {});
  return run;
}

function emptyState() {
  return {
    seen: {},
    baselinedUrls: {},
    baselineUntil: 0,
    lastCheck: 0,
    alerts: [],
    attempts: {},
    drafts: {},
    unread: 0,
    stats: {
      lastCheck: 0,
      lastError: '',
      message: '',
      level: '',
      visible: 0,
      sentToday: 0,
      day: '',
      skipped: 0,
      drafting: '',
      lastTitle: '',
      baselineNoteAt: 0
    }
  };
}

function dayStamp(ts) {
  const date = new Date(ts || Date.now());
  return date.getFullYear() + '-' + (date.getMonth() + 1) + '-' + date.getDate();
}

function pruneMap(map, max) {
  const entries = Object.entries(map || {});
  if (entries.length <= max) return map || {};
  entries.sort(function (a, b) { return a[1] - b[1]; });
  return Object.fromEntries(entries.slice(entries.length - max));
}

async function loadSettings() {
  const bag = await chrome.storage.local.get('settings');
  const settings = WorkanaSettings.normalize(bag.settings);
  if (!bag.settings) await chrome.storage.local.set({ settings: settings });
  return settings;
}

async function loadState() {
  const bag = await chrome.storage.local.get('state');
  const base = emptyState();
  const state = bag.state && typeof bag.state === 'object' ? bag.state : {};
  return {
    seen: state.seen || {},
    baselinedUrls: state.baselinedUrls || {},
    baselineUntil: state.baselineUntil || 0,
    lastCheck: state.lastCheck || 0,
    alerts: Array.isArray(state.alerts) ? state.alerts : [],
    attempts: state.attempts || {},
    drafts: state.drafts || {},
    unread: state.unread || 0,
    stats: Object.assign(base.stats, state.stats || {})
  };
}

async function paintBadge(state) {
  const count = state.unread || 0;
  await chrome.action.setBadgeBackgroundColor({ color: '#0E5C56' });
  await chrome.action.setBadgeText({ text: count ? String(Math.min(count, 99)) : '' });
}

async function saveState(state) {
  state.seen = pruneMap(state.seen, 2000);
  state.attempts = pruneMap(state.attempts, 200);
  const draftEntries = Object.entries(state.drafts || {});
  if (draftEntries.length > 30) {
    state.drafts = Object.fromEntries(draftEntries.slice(draftEntries.length - 30));
  }
  state.alerts = (state.alerts || []).slice(0, 40);
  await chrome.storage.local.set({ state: state });
  await paintBadge(state);
}

function sleep(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

async function postJson(url, body, ms) {
  const ctrl = new AbortController();
  const timer = setTimeout(function () { ctrl.abort(); }, ms);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: ctrl.signal
    });
    const text = await res.text();
    return { ok: res.ok, status: res.status, text: text };
  } catch (err) {
    if (err && err.name === 'AbortError') throw new Error('The request timed out.');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function callTab(tabId, message) {
  return new Promise(function (resolve, reject) {
    chrome.tabs.sendMessage(tabId, message, function (response) {
      const err = chrome.runtime.lastError;
      if (err) reject(new Error(err.message));
      else resolve(response || null);
    });
  });
}

async function workanaTabs() {
  return chrome.tabs.query({ url: ['https://www.workana.com/*', 'https://workana.com/*'] });
}

async function ensureWatcherTab(settings, create) {
  const tabs = await workanaTabs();
  const existing = tabs.find(function (tab) { return tab.id === leaderId; }) || tabs[0];
  if (existing) return existing;
  if (!create && !settings.keepTab) return null;
  const url = (settings.searchUrls && settings.searchUrls[0]) || DEFAULT_SEARCH;
  return chrome.tabs.create({ url: url, active: false });
}

function armAlarm(settings) {
  const minutes = Math.max(0.5, (settings && settings.pollSeconds ? settings.pollSeconds : 15) / 60);
  chrome.alarms.create('poll', { delayInMinutes: minutes });
}

async function askDetail(tabId, url) {
  if (!tabId || !WorkanaParse.isJobUrl(url)) return null;
  try {
    const response = await callTab(tabId, { type: 'FETCH_DETAIL', url: url });
    if (response && response.ok && response.detail) return response.detail;
  } catch (err) {
    return null;
  }
  return null;
}

function openaiError(status, body) {
  let message = '';
  try {
    message = JSON.parse(body).error?.message || '';
  } catch (err) {
    message = '';
  }
  if (status === 401) return 'OpenAI rejected the API key.';
  if (status === 429) return message ? 'OpenAI limit: ' + message.slice(0, 220) : 'OpenAI rate limit or quota was hit.';
  return (message || ('OpenAI error ' + status)).slice(0, 300);
}

async function createDraft(settings, job) {
  const body = {
    model: settings.openaiModel || 'gpt-4o-mini',
    temperature: 0.7,
    max_tokens: 320,
    response_format: { type: 'json_object' },
    messages: WorkanaDraft.buildMessages(settings, job)
  };

  async function send(payload) {
    const ctrl = new AbortController();
    const timer = setTimeout(function () { ctrl.abort(); }, 45000);
    try {
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer ' + settings.openaiKey
        },
        body: JSON.stringify(payload),
        signal: ctrl.signal
      });
      const text = await res.text();
      return { ok: res.ok, status: res.status, text: text };
    } catch (err) {
      if (err && err.name === 'AbortError') throw new Error('OpenAI timed out.');
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  let response = await send(body);
  if (!response.ok) {
    const message = openaiError(response.status, response.text);
    let changed = false;
    if (/temperature/i.test(message) && Object.prototype.hasOwnProperty.call(body, 'temperature')) {
      delete body.temperature;
      changed = true;
    }
    if (/max_tokens|unsupported parameter/i.test(message) && body.max_tokens) {
      body.max_completion_tokens = body.max_tokens;
      delete body.max_tokens;
      delete body.temperature;
      changed = true;
    }
    if (/response_format|json_object/i.test(message) && body.response_format) {
      delete body.response_format;
      changed = true;
    }
    if (changed) response = await send(body);
    else throw new Error(message);
  }
  if (!response.ok) throw new Error(openaiError(response.status, response.text));

  let data;
  try {
    data = JSON.parse(response.text);
  } catch (err) {
    throw new Error('OpenAI returned an unreadable response.');
  }
  const content = data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  return WorkanaDraft.readDraft(content, job, settings.profile && settings.profile.rate);
}

async function deliverTelegram(settings, job, draft) {
  if (!WorkanaTelegram.validToken(settings.telegramToken)) {
    throw new Error('The Telegram bot token looks incomplete.');
  }
  if (!settings.telegramChatId) throw new Error('Add a Telegram chat id.');
  const parts = WorkanaTelegram.splitText(WorkanaTelegram.buildText(job));
  const endpoint = 'https://api.telegram.org/bot' + settings.telegramToken + '/sendMessage';
  for (let i = 0; i < parts.length; i++) {
    const payload = {
      chat_id: settings.telegramChatId,
      text: parts[i],
      parse_mode: 'HTML',
      disable_web_page_preview: true
    };
    if (i === 0) {
      const markup = WorkanaTelegram.keyboard(job);
      if (markup) payload.reply_markup = markup;
    }
    const response = await postJson(endpoint, payload, 20000);
    let data = {};
    try { data = JSON.parse(response.text); } catch (err) { data = {}; }
    if (response.ok && data.ok) continue;
    const description = data.description || response.text || ('HTTP ' + response.status);
    if (/parse entities/i.test(description)) {
      const plain = {
        chat_id: payload.chat_id,
        text: parts[i].replace(/<[^>]+>/g, ''),
        disable_web_page_preview: true,
        reply_markup: payload.reply_markup
      };
      const retry = await postJson(endpoint, plain, 20000);
      let retryData = {};
      try { retryData = JSON.parse(retry.text); } catch (err) { retryData = {}; }
      if (retry.ok && retryData.ok) continue;
      throw new Error(WorkanaTelegram.humanError(retryData.description || description));
    }
    throw new Error(WorkanaTelegram.humanError(description));
  }
}

async function deliverProposal(settings, job, draft) {
  const text = WorkanaTelegram.buildProposal(job, draft);
  if (!text) return;
  await sendHtml(settings, settings.telegramChatId, text, null);
}

async function sendHtml(settings, chatId, text, markup) {
  const endpoint = 'https://api.telegram.org/bot' + settings.telegramToken + '/sendMessage';
  const payload = {
    chat_id: chatId,
    text: text,
    parse_mode: 'HTML',
    disable_web_page_preview: true
  };
  if (markup) payload.reply_markup = markup;
  const response = await postJson(endpoint, payload, 20000);
  let data = {};
  try { data = JSON.parse(response.text); } catch (err) { data = {}; }
  if (response.ok && data.ok) return;
  const description = data.description || response.text || ('HTTP ' + response.status);
  if (/parse entities/i.test(description)) {
    const plain = {
      chat_id: chatId,
      text: text.replace(/<[^>]+>/g, ''),
      disable_web_page_preview: true
    };
    const retry = await postJson(endpoint, plain, 20000);
    let retryData = {};
    try { retryData = JSON.parse(retry.text); } catch (err) { retryData = {}; }
    if (retry.ok && retryData.ok) return;
    throw new Error(WorkanaTelegram.humanError(retryData.description || description));
  }
  throw new Error(WorkanaTelegram.humanError(description));
}

let updatesAbort = null;

async function answerCallback(settings, id, text) {
  if (!id || !WorkanaTelegram.validToken(settings.telegramToken)) return;
  try {
    await postJson('https://api.telegram.org/bot' + settings.telegramToken + '/answerCallbackQuery', {
      callback_query_id: id,
      text: text || ''
    }, 10000);
  } catch (err) {
    console.error('[Workana Job Bot]', err);
  }
}

async function handleGenerateCallback(query) {
  const settings = await loadSettings();
  const from = query.message && query.message.chat && String(query.message.chat.id);
  if (!from || from !== String(settings.telegramChatId)) {
    await answerCallback(settings, query.id, '');
    return;
  }
  const key = String(query.data || '').slice(2);
  const state = await loadState();
  const alert = (state.alerts || []).find(function (item) { return item.tgKey === key; });
  if (!alert) {
    await answerCallback(settings, query.id, 'That job is no longer in the recent list.');
    return;
  }
  if (!settings.openaiKey) {
    await answerCallback(settings, query.id, 'Add an OpenAI key in the extension settings.');
    return;
  }
  if (state.stats.drafting && state.stats.drafting === alert.title) {
    await answerCallback(settings, query.id, 'Already writing this proposal.');
    return;
  }
  await answerCallback(settings, query.id, 'Writing the proposal…');
  const result = await generateProposal(alert.id);
  if (!result.ok) {
    try {
      await sendHtml(settings, settings.telegramChatId, WorkanaTelegram.esc(result.error || 'Could not generate the proposal'), null);
    } catch (err) {
      console.error('[Workana Job Bot]', err);
    }
  }
}

async function pullUpdates(timeoutSec) {
  const settings = await loadSettings();
  if (!WorkanaTelegram.validToken(settings.telegramToken) || !settings.telegramChatId) {
    await sleep(5000);
    return;
  }
  const bag = await chrome.storage.local.get('telegramOffset');
  const offset = Number(bag.telegramOffset) || 0;
  const ctrl = new AbortController();
  updatesAbort = ctrl;
  const timer = setTimeout(function () { ctrl.abort(); }, (timeoutSec + 8) * 1000);
  let response;
  try {
    const qs = 'timeout=' + timeoutSec + '&limit=20' + (offset ? '&offset=' + offset : '');
    response = await fetch('https://api.telegram.org/bot' + settings.telegramToken + '/getUpdates?' + qs, { signal: ctrl.signal });
  } catch (err) {
    if (err && err.name === 'AbortError') return;
    throw err;
  } finally {
    clearTimeout(timer);
    if (updatesAbort === ctrl) updatesAbort = null;
  }
  let data = {};
  try { data = await response.json(); } catch (err) { data = {}; }
  if (!data.ok) {
    if (/conflict/i.test(data.description || '')) await sleep(1000);
    return;
  }
  let next = offset;
  const callbacks = [];
  (data.result || []).forEach(function (update) {
    if (update.update_id >= next) next = update.update_id + 1;
    if (update.callback_query && String(update.callback_query.data || '').indexOf('g:') === 0) {
      callbacks.push(update.callback_query);
    }
  });
  if (next !== offset) await chrome.storage.local.set({ telegramOffset: next });
  for (let i = 0; i < callbacks.length; i++) {
    await enqueue(function () { return handleGenerateCallback(callbacks[i]); });
  }
}

function startTelegramLoop() {
  if (startTelegramLoop.started) return;
  startTelegramLoop.started = true;
  (async function loop() {
    while (true) {
      try {
        await pullUpdates(20);
      } catch (err) {
        console.error('[Workana Job Bot]', err);
        await sleep(4000);
      }
    }
  })();
}

function makeAlert(job, draft, telegramError) {
  return {
    id: job.id,
    title: job.title,
    url: job.url,
    budget: job.budget || '',
    bids: job.bids,
    published: job.published || '',
    country: job.country || '',
    client: job.client || '',
    clientFeedback: job.clientFeedback || '',
    tgKey: job.tgKey || '',
    skills: job.skills || [],
    description: job.description || '',
    spec: job.spec || '',
    bid: (draft && draft.bid) || '',
    price: (draft && draft.price) || '',
    fit: (draft && draft.fit) || '',
    why: (draft && draft.why) || '',
    draftError: (draft && draft.error) || '',
    missingKey: !!(draft && draft.missingKey),
    telegramError: telegramError || '',
    at: Date.now()
  };
}

function bumpSent(state) {
  const day = dayStamp();
  if (state.stats.day !== day) {
    state.stats.day = day;
    state.stats.sentToday = 0;
  }
  state.stats.sentToday += 1;
}

function notify(alert) {
  const id = String(alert.id);
  const bits = [];
  if (alert.budget) bits.push(alert.budget);
  if (alert.bids != null) bits.push(alert.bids + ' bids');
  if (alert.price) bits.push('Draft ' + alert.price);
  chrome.notifications.clear(id, function () {
    chrome.notifications.create(id, {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icons/icon128.png'),
      title: alert.title,
      message: bits.join(' · ') || 'New Workana job',
      priority: 2
    });
  });
}

async function handleJob(job, settings, state, tabId, force) {
  if (!force) {
    const listing = WorkanaParse.passesFilters(job, settings, 'listing');
    if (listing === 'reject') {
      state.seen[job.id] = Date.now();
      state.stats.skipped = (state.stats.skipped || 0) + 1;
      return;
    }
  }

  let full = job;
  let detailFetched = false;
  if (settings.fetchDetails && WorkanaParse.isJobUrl(job.url)) {
    const detail = await askDetail(tabId, job.url);
    if (detail) {
      full = WorkanaParse.mergeDetail(job, detail);
      detailFetched = true;
    }
  }

  if (!force) {
    const stage = detailFetched || !settings.fetchDetails ? 'full' : 'listing';
    const decision = WorkanaParse.passesFilters(full, settings, stage);
    if (decision === 'reject') {
      state.seen[full.id] = Date.now();
      state.stats.skipped = (state.stats.skipped || 0) + 1;
      return;
    }
  }

  let telegramError = '';
  const telegramReady = settings.telegramToken && settings.telegramChatId;
  const previousEarly = (state.alerts || []).find(function (item) { return item.id === full.id; });
  full.tgKey = (previousEarly && previousEarly.tgKey) || Math.random().toString(36).slice(2, 10);
  if (telegramReady && !force) {
    try {
      await deliverTelegram(settings, full, null);
    } catch (err) {
      telegramError = err.message || 'Telegram failed';
    }
  }

  const attempts = state.attempts[full.id] || 0;
  if (telegramError && attempts < 2 && !force) {
    state.attempts[full.id] = attempts + 1;
    state.stats.lastError = telegramError;
    state.stats.message = telegramError;
    state.stats.level = 'error';
    return;
  }

  state.seen[full.id] = Date.now();
  delete state.attempts[full.id];
  const previous = (state.alerts || []).find(function (item) { return item.id === full.id; });
  const alert = makeAlert(full, null, telegramError);
  if (previous && previous.bid) {
    alert.bid = previous.bid;
    alert.price = previous.price;
    alert.fit = previous.fit;
    alert.why = previous.why;
  }
  state.alerts = [alert].concat(state.alerts.filter(function (item) { return item.id !== alert.id; })).slice(0, 40);
  state.unread = (state.unread || 0) + 1;
  bumpSent(state);
  state.stats.drafting = '';
  state.stats.lastTitle = full.title;
  state.stats.lastError = telegramError;
  state.stats.message = telegramError;
  state.stats.level = telegramError ? 'error' : '';
  await saveState(state);
  if (settings.desktopNotify && !force) notify(alert);
  console.info('[Workana Job Bot]', full.title);
}

async function ingest(msg, tabId) {
  const settings = await loadSettings();
  if (!settings.enabled) return;
  const state = await loadState();
  const parsed = msg.parsed;
  if (!parsed || !parsed.hasList) {
    state.stats.lastError = 'Workana did not return the jobs list. Refresh that tab if a security check is showing.';
    state.stats.message = state.stats.lastError;
    state.stats.level = 'error';
    state.stats.drafting = '';
    await saveState(state);
    return;
  }

  const jobs = parsed.jobs || [];
  const now = Date.now();
  const key = WorkanaParse.canonicalUrl(msg.url);
  const away = state.lastCheck && now - state.lastCheck > 30 * 60 * 1000;
  if (away && !settings.catchUp) state.awayMark = now;
  const baselining = !key || !state.baselinedUrls[key] || (!settings.catchUp && state.awayMark && (state.baselinedUrls[key] || 0) < state.awayMark);

  state.lastCheck = now;
  state.stats.lastCheck = now;
  state.stats.visible = jobs.length;
  if (state.stats.level === 'error' && /jobs list|security check|timed out|Workana returned/i.test(state.stats.lastError || '')) {
    state.stats.lastError = '';
    state.stats.message = '';
    state.stats.level = '';
  }

  if (baselining) {
    jobs.forEach(function (job) { state.seen[job.id] = now; });
    if (key) state.baselinedUrls[key] = now;
    state.stats.drafting = '';
    state.stats.level = 'info';
    state.stats.baselineNoteAt = now;
    state.stats.message = 'Caught up with ' + jobs.length + ' jobs already listed. New ones will ping you.';
    await saveState(state);
    return;
  }

  const fresh = jobs.filter(function (job) { return job && job.id && !state.seen[job.id]; });
  if (!fresh.length) {
    state.stats.drafting = '';
    const keepBaseline = state.stats.baselineNoteAt && now - state.stats.baselineNoteAt < 120000;
    const keepError = state.stats.level === 'error';
    if (!keepBaseline && !keepError) {
      state.stats.message = '';
      state.stats.level = '';
    }
    await saveState(state);
    return;
  }

  await saveState(state);
  for (let i = 0; i < fresh.length; i++) {
    await handleJob(fresh[i], settings, state, tabId, false);
    await saveState(state);
    if (i < fresh.length - 1) await sleep(400);
  }
}

function replaceAlert(state, alert) {
  let found = false;
  state.alerts = (state.alerts || []).map(function (item) {
    if (item.id !== alert.id) return item;
    found = true;
    return alert;
  });
  if (!found) state.alerts = [alert].concat(state.alerts).slice(0, 40);
}

async function generateProposal(id) {
  const settings = await loadSettings();
  if (!settings.openaiKey) return { ok: false, error: 'Add an OpenAI key in Settings.' };
  const state = await loadState();
  const alert = (state.alerts || []).find(function (item) { return item.id === id; });
  if (!alert) return { ok: false, error: 'That job is no longer in the recent list.' };
  state.stats.drafting = alert.title;
  await saveState(state);
  try {
    let job = alert;
    if (settings.fetchDetails && WorkanaParse.isJobUrl(alert.url)) {
      const tabs = await workanaTabs();
      const tab = tabs.find(function (item) { return item.id === leaderId; }) || tabs[0];
      const detail = tab ? await askDetail(tab.id, alert.url) : null;
      if (detail) job = WorkanaParse.mergeDetail(alert, detail);
    }
    const draft = await createDraft(settings, job);
    const updated = Object.assign({}, alert, {
      title: job.title || alert.title,
      description: job.description || alert.description,
      spec: job.spec || alert.spec,
      skills: job.skills && job.skills.length ? job.skills : alert.skills,
      bid: draft.bid,
      price: draft.price || '',
      fit: draft.fit || '',
      why: draft.why || '',
      draftError: '',
      missingKey: false
    });
    replaceAlert(state, updated);
    state.stats.drafting = '';
    state.stats.lastError = '';
    await saveState(state);
    if (settings.telegramToken && settings.telegramChatId) {
      try {
        await deliverProposal(settings, updated, draft);
      } catch (sendErr) {
        console.error('[Workana Job Bot]', sendErr);
      }
    }
    return { ok: true, bid: draft.bid };
  } catch (err) {
    const failed = Object.assign({}, alert, { draftError: err.message || 'Could not generate the proposal' });
    replaceAlert(state, failed);
    state.stats.drafting = '';
    state.stats.lastError = failed.draftError;
    state.stats.message = failed.draftError;
    state.stats.level = 'error';
    await saveState(state);
    return { ok: false, error: failed.draftError };
  }
}

async function retryAlert(id) {
  const settings = await loadSettings();
  const state = await loadState();
  const alert = (state.alerts || []).find(function (item) { return item.id === id; });
  if (!alert) return { ok: false, error: 'That job is no longer in the recent list.' };
  let telegramError = '';
  try {
    await deliverTelegram(settings, alert, null);
  } catch (err) {
    telegramError = err.message || 'Telegram failed';
  }
  replaceAlert(state, Object.assign({}, alert, { telegramError: telegramError }));
  state.stats.lastError = telegramError;
  state.stats.message = telegramError;
  state.stats.level = telegramError ? 'error' : '';
  await saveState(state);
  return { ok: !telegramError, error: telegramError };
}

async function checkNow() {
  const settings = await loadSettings();
  if (!settings.enabled) {
    settings.enabled = true;
    await chrome.storage.local.set({ settings: settings });
  }
  const tab = await ensureWatcherTab(settings, true);
  if (!tab) return { ok: false, error: 'Open a Workana tab, or turn on “Keep a Workana tab open”.' };
  leaderId = tab.id;
  try {
    await callTab(tab.id, { type: 'POLL_NOW' });
    return { ok: true, detail: 'Checking Workana now.' };
  } catch (err) {
    return { ok: true, detail: 'Workana is opening. The first check runs when the page finishes loading.' };
  }
}

async function detectChat(token) {
  if (!WorkanaTelegram.validToken(token)) {
    return { ok: false, error: 'That does not look like a bot token from BotFather.' };
  }
  if (updatesAbort) {
    updatesAbort.abort();
    await sleep(400);
  }
  const response = await fetch('https://api.telegram.org/bot' + token + '/getUpdates?limit=20&timeout=0');
  const data = await response.json();
  if (!data.ok) return { ok: false, error: WorkanaTelegram.humanError(data.description || 'Telegram rejected the token') };
  const updates = data.result || [];
  let chat = null;
  for (let i = updates.length - 1; i >= 0; i--) {
    const item = updates[i];
    chat = (item.message && item.message.chat)
      || (item.edited_message && item.edited_message.chat)
      || (item.channel_post && item.channel_post.chat)
      || (item.my_chat_member && item.my_chat_member.chat)
      || null;
    if (chat && chat.id != null) break;
    chat = null;
  }
  if (!chat) {
    return { ok: false, error: 'No messages yet. Open your bot in Telegram, send /start, then detect again.' };
  }
  const name = chat.title || [chat.first_name, chat.last_name].filter(Boolean).join(' ') || (chat.username ? '@' + chat.username : 'chat');
  return { ok: true, chatId: String(chat.id), name: name };
}

async function testTelegram(token, chatId) {
  if (!WorkanaTelegram.validToken(token)) return { ok: false, error: 'That does not look like a bot token from BotFather.' };
  if (!String(chatId || '').trim()) return { ok: false, error: 'Add a chat id first. Detect chat can fill it in.' };
  await deliverTelegram(
    { telegramToken: String(token).trim(), telegramChatId: String(chatId).trim() },
    {
      title: 'Workana Job Bot is connected',
      url: DEFAULT_SEARCH,
      budget: '',
      bids: null,
      skills: [],
      note: 'New jobs will show up here. Tap Generate proposal when you want a bid.'
    },
    null
  );
  return { ok: true, detail: 'Test message sent.' };
}

async function testOpenAI(key, model) {
  const trimmed = String(key || '').trim();
  if (trimmed.length < 20) return { ok: false, error: 'Paste a full OpenAI API key.' };
  const settings = {
    openaiKey: trimmed,
    openaiModel: String(model || 'gpt-4o-mini').trim() || 'gpt-4o-mini',
    proposalLanguage: 'en',
    profile: { name: 'Test', headline: '', skills: '', experience: '', rate: '', portfolio: '', languages: '', notes: '' }
  };
  const job = {
    title: 'Connection test',
    budget: 'USD 50 - 100',
    bids: 0,
    description: 'Reply with a two-sentence test proposal for a small landing page fix.',
    skills: ['HTML'],
    spec: '',
    published: 'just now',
    country: ''
  };
  const draft = await createDraft(settings, job);
  if (!draft.bid) return { ok: false, error: 'OpenAI returned an empty response.' };
  return { ok: true, detail: 'OpenAI key works with ' + settings.openaiModel + '.' };
}

async function pollTick() {
  let settings = null;
  try {
    settings = await loadSettings();
  } catch (err) {
    console.error('[Workana Job Bot]', err);
  }
  armAlarm(settings);
  if (!settings || !settings.enabled) return;
  const tab = await ensureWatcherTab(settings, false);
  if (!tab) return;
  leaderId = tab.id;
  try {
    await callTab(tab.id, { type: 'POLL_NOW' });
  } catch (err) {
    const tabs = await workanaTabs();
    const other = tabs.find(function (item) { return item.id !== tab.id; });
    if (!other) return;
    leaderId = other.id;
    chrome.tabs.sendMessage(other.id, { type: 'POLL_NOW' }, function () { void chrome.runtime.lastError; });
  }
}

async function claimLeader(tabId, force) {
  if (!tabId) return { leader: false };
  if (force) {
    leaderId = tabId;
    return { leader: true };
  }
  if (leaderId && leaderId !== tabId) {
    try {
      await chrome.tabs.get(leaderId);
    } catch (err) {
      leaderId = null;
    }
  }
  if (!leaderId) leaderId = tabId;
  return { leader: leaderId === tabId };
}

chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
  const tabId = sender.tab && sender.tab.id;
  if (!msg || !msg.type) return;

  if (msg.type === 'CLAIM_LEADER') {
    claimLeader(tabId, !!msg.force).then(sendResponse);
    return true;
  }

  if (msg.type === 'HEARTBEAT') {
    if (tabId) leaderId = tabId;
    chrome.storage.local.set({ live: { at: Date.now(), tabId: tabId || null } });
    sendResponse({ ok: true });
    return;
  }

  if (msg.type === 'JOBS_SNAPSHOT') {
    enqueue(function () { return ingest(msg, tabId); }).catch(function (err) {
      console.error('[Workana Job Bot]', err);
    });
    sendResponse({ ok: true });
    return;
  }

  if (msg.type === 'WATCH_ERROR') {
    enqueue(async function () {
      const state = await loadState();
      state.stats.lastError = String(msg.error || 'Workana check failed').slice(0, 300);
      state.stats.message = state.stats.lastError;
      state.stats.level = 'error';
      state.stats.drafting = '';
      await saveState(state);
    });
    sendResponse({ ok: true });
    return;
  }

  if (msg.type === 'MARK_READ') {
    enqueue(async function () {
      const state = await loadState();
      state.unread = 0;
      await saveState(state);
    });
    sendResponse({ ok: true });
    return;
  }

  if (msg.type === 'CHECK_NOW') {
    checkNow().then(sendResponse).catch(function (err) {
      sendResponse({ ok: false, error: err.message });
    });
    return true;
  }

  if (msg.type === 'RETRY') {
    enqueue(function () { return retryAlert(msg.id); }).then(sendResponse).catch(function (err) {
      sendResponse({ ok: false, error: err.message });
    });
    return true;
  }

  if (msg.type === 'GENERATE') {
    enqueue(function () { return generateProposal(msg.id); }).then(sendResponse).catch(function (err) {
      sendResponse({ ok: false, error: err.message || 'Could not generate the proposal' });
    });
    return true;
  }

  if (msg.type === 'RESET_SEEN') {
    enqueue(async function () {
      const state = await loadState();
      state.seen = {};
      state.baselinedUrls = {};
      state.baselineUntil = 0;
      state.awayMark = 0;
      state.attempts = {};
      state.drafts = {};
      state.stats.message = 'Memory cleared. The next check memorizes the jobs already on the page.';
      state.stats.level = 'info';
      state.stats.baselineNoteAt = Date.now();
      await saveState(state);
      return { ok: true };
    }).then(sendResponse);
    return true;
  }

  if (msg.type === 'DETECT_CHAT') {
    detectChat(msg.token).then(sendResponse).catch(function (err) {
      sendResponse({ ok: false, error: err.message });
    });
    return true;
  }

  if (msg.type === 'TEST_TELEGRAM') {
    testTelegram(msg.token, msg.chatId).then(sendResponse).catch(function (err) {
      sendResponse({ ok: false, error: err.message || 'Telegram test failed' });
    });
    return true;
  }

  if (msg.type === 'TEST_OPENAI') {
    testOpenAI(msg.key, msg.model).then(sendResponse).catch(function (err) {
      sendResponse({ ok: false, error: err.message || 'OpenAI test failed' });
    });
    return true;
  }

  if (msg.type === 'WATCH_CHANGED') {
    loadSettings().then(function (settings) {
      armAlarm(settings);
      if (settings.enabled) return checkNow();
      return { ok: true };
    }).then(sendResponse).catch(function (err) {
      sendResponse({ ok: false, error: err.message });
    });
    return true;
  }
});

chrome.alarms.onAlarm.addListener(function (alarm) {
  if (alarm.name === 'poll') pollTick();
});

chrome.tabs.onRemoved.addListener(function (id) {
  if (id === leaderId) leaderId = null;
});

chrome.tabs.onUpdated.addListener(function (tabId, info, tab) {
  if (info.status !== 'complete' || !tab.url || !/^https:\/\/([^/]+\.)?workana\.com\//.test(tab.url)) return;
  chrome.tabs.sendMessage(tabId, { type: 'POLL_NOW' }, function () { void chrome.runtime.lastError; });
});

chrome.notifications.onClicked.addListener(function (id) {
  enqueue(async function () {
    const state = await loadState();
    const alert = (state.alerts || []).find(function (item) { return item.id === id; });
    if (alert && alert.url) await chrome.tabs.create({ url: alert.url });
  });
});

chrome.runtime.onInstalled.addListener(function (details) {
  enqueue(async function () {
    const bag = await chrome.storage.local.get(['settings', 'state']);
    if (!bag.settings) await chrome.storage.local.set({ settings: WorkanaSettings.normalize(null) });
    if (!bag.state) await chrome.storage.local.set({ state: emptyState() });
    const state = await loadState();
    await paintBadge(state);
    if (details.reason === 'install') chrome.runtime.openOptionsPage();
  });
  armAlarm(null);
});

chrome.runtime.onStartup.addListener(function () {
  armAlarm(null);
});

armAlarm(null);
startTelegramLoop();
enqueue(async function () {
  const state = await loadState();
  await paintBadge(state);
});
