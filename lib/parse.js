(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.WorkanaParse = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function fold(value) {
    return String(value || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/\p{M}/gu, '');
  }

  function squash(value) {
    return String(value || '').replace(/\s+/g, ' ').trim();
  }

function readText(el, dropLinks, keepButtons) {
  if (!el) return '';
  const clone = el.cloneNode(true);
  clone.querySelectorAll(keepButtons ? 'script, style' : 'button, script, style').forEach(function (node) {
    node.remove();
  });
  if (dropLinks) {
    clone.querySelectorAll('a').forEach(function (node) {
      node.remove();
    });
  }
  return squash(clone.textContent);
}

  function safeUrl(value) {
    try {
      const url = new URL(String(value || ''), 'https://www.workana.com');
      if (url.protocol !== 'https:') return null;
      if (!/(^|\.)workana\.com$/.test(url.hostname)) return null;
      url.hash = '';
      return url;
    } catch (err) {
      return null;
    }
  }

  function isJobsUrl(value) {
    const url = safeUrl(value);
    return !!url && /\/jobs\/?$/.test(url.pathname);
  }

  function isJobUrl(value) {
    const url = safeUrl(value);
    return !!url && /\/job\/[^/]+/.test(url.pathname);
  }

  function canonicalUrl(value) {
    const url = safeUrl(value);
    if (!url) return '';
    return url.origin + url.pathname + url.search;
  }

  function jobIdFromHref(href) {
    const match = String(href || '').match(/\/job\/([^/?#]+)/);
    if (!match) return '';
    try {
      return decodeURIComponent(match[1]);
    } catch (err) {
      return match[1];
    }
  }

  function firstInt(text) {
    const cleaned = String(text || '').replace(/[.,](?=\d{3}\b)/g, '');
    const match = cleaned.match(/\d+/);
    return match ? parseInt(match[0], 10) : null;
  }

  function moneyNumbers(text) {
    if (!text) return [];
    const cleaned = String(text)
      .replace(/(\d)\.(?=\d{3}(\D|$))/g, '$1')
      .replace(/(\d),(?=\d{3}(\D|$))/g, '$1')
      .replace(/(\d),(?=\d{1,2}(\D|$))/g, '$1.');
    return Array.from(cleaned.matchAll(/\d+(?:\.\d+)?/g))
      .map(function (match) { return parseFloat(match[0]); })
      .filter(function (n) { return n > 0 && n < 1e8; });
  }

  function usefulBudget(text) {
    return !!text && /\d/.test(text);
  }

  function ageMinutes(text) {
    const raw = String(text || '').trim();
    if (!raw) return null;
    const cleaned = raw.indexOf(':') !== -1 ? raw.split(':').slice(1).join(':') : raw;
    const t = fold(cleaned);
    if (!t) return null;
    if (/second|segundo/.test(t) || /just now|agora mesmo|ahora mismo|neste momento|en este momento/.test(t)) {
      return 0;
    }
    if (/\byesterday\b|\bontem\b|\bayer\b/.test(t)) return 1440;
    let match = t.match(/(\d+)\s*(minute|minuto)/);
    if (match) return parseInt(match[1], 10);
    if (/\b(a|an|um|una)\s+(minute|minuto)/.test(t)) return 1;
    match = t.match(/(\d+)\s*(hour|hora)/);
    if (match) return parseInt(match[1], 10) * 60;
    if (/\b(an|a|uma)\s+(hour|hora)/.test(t)) return 60;
    match = t.match(/(\d+)\s*(day|dia)/);
    if (match) return parseInt(match[1], 10) * 1440;
    if (/\b(a|um)\s+(day|dia)/.test(t)) return 1440;
    match = t.match(/(\d+)\s*(week|semana)/);
    if (match) return parseInt(match[1], 10) * 10080;
    return null;
  }

  function keywords(value) {
    return String(value || '')
      .split(/[\n,]/)
      .map(function (part) { return fold(part).trim(); })
      .filter(Boolean);
  }

  function haystack(job) {
    return fold([
      job.title,
      job.description,
      job.spec,
      (job.skills || []).join(' '),
      job.country,
      job.client,
      job.budget
    ].join('\n'));
  }

  function numberSetting(value) {
    if (value === '' || value == null) return null;
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return null;
    return n;
  }

  function budgetOk(job, settings) {
    const min = numberSetting(settings.minBudget);
    const max = numberSetting(settings.maxBudget);
    if (min == null && max == null) return true;
    const nums = moneyNumbers(job.budget);
    if (!nums.length) return true;
    const lo = Math.min.apply(null, nums);
    const hi = Math.max.apply(null, nums);
    if (min != null && hi < min) return false;
    if (max != null && lo > max) return false;
    return true;
  }

  function ageOk(job, settings) {
    const limit = numberSetting(settings.maxAgeMinutes);
    if (limit == null) return true;
    const age = ageMinutes(job.published);
    if (age == null) return true;
    return age <= limit;
  }

  function passesFilters(job, settings, stage) {
    const text = haystack(job);
    const excluded = keywords(settings.excludeKeywords);
    if (excluded.some(function (word) { return text.indexOf(word) !== -1; })) return 'reject';

    const maxBids = numberSetting(settings.maxBids);
    if (maxBids != null && job.bids != null && job.bids > maxBids) return 'reject';
    if (!budgetOk(job, settings)) return 'reject';
    if (!ageOk(job, settings)) return 'reject';

    const included = keywords(settings.includeKeywords);
    if (!included.length) return 'allow';
    if (included.some(function (word) { return text.indexOf(word) !== -1; })) return 'allow';
    return stage === 'full' ? 'reject' : 'need-detail';
  }

  function skillText(link) {
    const text = squash(link.textContent);
    if (!text || text === '+' || /^\+\d+$/.test(text)) return '';
    return text.slice(0, 80);
  }

  function parseCard(card) {
    const link = card.querySelector('.project-title a[href*="/job/"], a[href*="/job/"]');
    if (!link) return null;
    const href = link.getAttribute('href') || '';
    const id = jobIdFromHref(href);
    const url = canonicalUrl(href);
    if (!id || !isJobUrl(url)) return null;

    const titled = card.querySelector('.project-title [title], .project-title span[title]');
    const title = squash(titled && titled.getAttribute('title') || link.textContent).slice(0, 300);
    if (!title) return null;

    const dateEl = card.querySelector('.project-main-details .date') || card.querySelector('.date');
    const bidsEl = card.querySelector('.project-main-details .bids') || card.querySelector('.bids');
    const budgetEl = card.querySelector('.budget .values') || card.querySelector('.budget');
    const skills = Array.from(card.querySelectorAll('.skills a')).map(skillText).filter(Boolean);

    return {
      id: id,
      url: url,
      title: title,
      published: readText(dateEl).replace(/^(published|publicado|publicada)\s*:\s*/i, '').slice(0, 80),
      bids: firstInt(readText(bidsEl)),
      budget: readText(budgetEl).slice(0, 80),
      description: readText(card.querySelector('.html-desc'), true).slice(0, 4000),
      skills: skills.slice(0, 20),
      country: readText(card.querySelector('.country-name')).slice(0, 80),
      client: readText(card.querySelector('.author-info, .user-name'), false, true).slice(0, 80),
      featured: card.classList.contains('project-item-featured'),
      spec: ''
    };
  }

  function parseListing(html) {
    const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
    const rootNode = doc.querySelector('#projects') || doc;
    const cards = Array.from(rootNode.querySelectorAll('.project-item'));
    const jobs = [];
    const seen = Object.create(null);
    cards.forEach(function (card) {
      const job = parseCard(card);
      if (!job || seen[job.id]) return;
      seen[job.id] = true;
      jobs.push(job);
    });
    return {
      hasList: !!doc.querySelector('#projects') || cards.length > 0,
      jobs: jobs
    };
  }

  function parseDetail(html) {
    const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
    const title = squash(doc.querySelector('h1') && doc.querySelector('h1').textContent).slice(0, 300);
    const description = readText(doc.querySelector('.expander, article .expander'), false).slice(0, 8000);
    const skills = Array.from(doc.querySelectorAll('article a.skill, .block-detail a.skill, .skills a.skill'))
      .map(skillText)
      .filter(Boolean);
    const spec = Array.from(doc.querySelectorAll('article p.mt20, .block-detail p.mt20'))
      .map(function (node) { return readText(node); })
      .filter(Boolean)
      .join('\n')
      .slice(0, 2000);
    const budget = readText(doc.querySelector('h4.budget, .budget')).slice(0, 80);
    const header = readText(doc.querySelector('#productName'));
    return {
      title: title,
      description: description,
      skills: unique(skills).slice(0, 20),
      spec: spec,
      budget: /^open$/i.test(budget) ? '' : budget,
      published: (header.match(/published[^.]{0,80}/i) || [''])[0].slice(0, 120)
    };
  }

  function unique(list) {
    const out = [];
    const seen = Object.create(null);
    list.forEach(function (item) {
      const key = fold(item);
      if (!key || seen[key]) return;
      seen[key] = true;
      out.push(item);
    });
    return out;
  }

  function mergeDetail(job, detail) {
    const next = Object.assign({}, job);
    if (!detail) return next;
    if (detail.description) next.description = detail.description;
    if (detail.skills && detail.skills.length) next.skills = detail.skills;
    if (detail.spec) next.spec = detail.spec;
    if (detail.title && (next.title.endsWith('...') || next.title.endsWith('…') || detail.title.length > next.title.length)) {
      next.title = detail.title;
    }
    if (!usefulBudget(next.budget) && usefulBudget(detail.budget)) next.budget = detail.budget;
    if (!next.published && detail.published) next.published = detail.published;
    return next;
  }

  return {
    fold: fold,
    isJobsUrl: isJobsUrl,
    isJobUrl: isJobUrl,
    canonicalUrl: canonicalUrl,
    moneyNumbers: moneyNumbers,
    usefulBudget: usefulBudget,
    ageMinutes: ageMinutes,
    passesFilters: passesFilters,
    parseListing: parseListing,
    parseDetail: parseDetail,
    mergeDetail: mergeDetail
  };
});
