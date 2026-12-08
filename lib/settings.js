(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.WorkanaSettings = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DEFAULT_SEARCH = 'https://www.workana.com/jobs?language=en';

  const DEFAULTS = {
    enabled: true,
    pollSeconds: 15,
    keepTab: true,
    followTab: true,
    showPill: true,
    fetchDetails: true,
    desktopNotify: true,
    catchUp: false,
    searchUrls: [DEFAULT_SEARCH],
    includeKeywords: '',
    excludeKeywords: '',
    maxBids: '',
    minBudget: '',
    maxBudget: '',
    maxAgeMinutes: '',
    minFit: 'any',
    telegramToken: '',
    telegramChatId: '',
    openaiKey: '',
    openaiModel: 'gpt-4o-mini',
    proposalLanguage: 'match',
    profile: {
      name: '',
      headline: '',
      skills: '',
      experience: '',
      rate: '',
      portfolio: '',
      languages: '',
      notes: ''
    }
  };

  function text(value, max) {
    return String(value == null ? '' : value).trim().slice(0, max);
  }

  function flag(raw, key) {
    return typeof raw[key] === 'boolean' ? raw[key] : DEFAULTS[key];
  }

  function normalize(raw) {
    const source = raw && typeof raw === 'object' ? raw : {};
    const profile = source.profile && typeof source.profile === 'object' ? source.profile : {};
    let poll = Number(source.pollSeconds);
    if (!Number.isFinite(poll)) poll = DEFAULTS.pollSeconds;
    poll = Math.max(10, Math.min(120, Math.round(poll)));

    const urls = Array.isArray(source.searchUrls)
      ? source.searchUrls
      : String(source.searchUrls || '').split(/\n+/);
    const searchUrls = [];
    urls.forEach(function (item) {
      const value = text(item, 500);
      if (!value || searchUrls.length >= 5) return;
      try {
        const url = new URL(value);
        if (url.protocol !== 'https:' || !/(^|\.)workana\.com$/.test(url.hostname)) return;
        if (!/\/jobs\/?$/.test(url.pathname)) return;
        const canonical = url.origin + url.pathname + url.search;
        if (searchUrls.indexOf(canonical) === -1) searchUrls.push(canonical);
      } catch (err) {
        /* skip invalid lines */
      }
    });

    const minFit = source.minFit === 'high' || source.minFit === 'medium' ? source.minFit : 'any';
    const language = source.proposalLanguage === 'en' || source.proposalLanguage === 'es' || source.proposalLanguage === 'pt'
      ? source.proposalLanguage
      : 'match';

    return {
      enabled: flag(source, 'enabled'),
      pollSeconds: poll,
      keepTab: flag(source, 'keepTab'),
      followTab: flag(source, 'followTab'),
      showPill: flag(source, 'showPill'),
      fetchDetails: flag(source, 'fetchDetails'),
      desktopNotify: flag(source, 'desktopNotify'),
      catchUp: flag(source, 'catchUp'),
      searchUrls: searchUrls.length ? searchUrls : DEFAULTS.searchUrls.slice(),
      includeKeywords: text(source.includeKeywords, 500),
      excludeKeywords: text(source.excludeKeywords, 500),
      maxBids: text(source.maxBids, 6),
      minBudget: text(source.minBudget, 10),
      maxBudget: text(source.maxBudget, 10),
      maxAgeMinutes: text(source.maxAgeMinutes, 6),
      minFit: minFit,
      telegramToken: text(source.telegramToken, 120),
      telegramChatId: text(source.telegramChatId, 64),
      openaiKey: text(source.openaiKey, 200),
      openaiModel: text(source.openaiModel, 64) || DEFAULTS.openaiModel,
      proposalLanguage: language,
      profile: {
        name: text(profile.name, 80),
        headline: text(profile.headline, 160),
        skills: text(profile.skills, 500),
        experience: text(profile.experience, 800),
        rate: text(profile.rate, 80),
        portfolio: text(profile.portfolio, 300),
        languages: text(profile.languages, 160),
        notes: text(profile.notes, 2000)
      }
    };
  }

  function searchUrlsFromText(value) {
    const lines = String(value || '').split(/\n+/).map(function (line) { return line.trim(); }).filter(Boolean);
    if (lines.length > 5) {
      throw new Error('Use up to 5 Workana search links.');
    }
    const urls = [];
    lines.forEach(function (line) {
      let url;
      try {
        url = new URL(line);
      } catch (err) {
        throw new Error('Invalid link: ' + line);
      }
      if (url.protocol !== 'https:' || !/(^|\.)workana\.com$/.test(url.hostname) || !/\/jobs\/?$/.test(url.pathname)) {
        throw new Error('Paste a Workana jobs search, like https://www.workana.com/jobs?language=en — ' + line);
      }
      urls.push(url.origin + url.pathname + url.search);
    });
    return urls;
  }

  return {
    DEFAULT_SEARCH: DEFAULT_SEARCH,
    DEFAULTS: DEFAULTS,
    normalize: normalize,
    searchUrlsFromText: searchUrlsFromText
  };
});
