(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.WorkanaTelegram = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function escAttr(value) {
    return esc(value).replace(/"/g, '&quot;');
  }

  function buildText(job, draft) {
    const lines = ['<b>New Workana job</b>', ''];
    const title = String(job.title || 'Workana job').replace(/\s+/g, ' ').trim();
    if (job.url) {
      lines.push('<b><a href="' + escAttr(job.url) + '">' + esc(title) + '</a></b>');
    } else {
      lines.push('<b>' + esc(title) + '</b>');
    }
    lines.push('');

    const meta = [];
    if (job.budget) meta.push(esc(job.budget));
    if (job.bids != null) meta.push(esc(String(job.bids)) + ' bids');
    if (job.published) meta.push(esc(job.published));
    if (meta.length) lines.push(meta.join(' · '));

    const who = [job.country, job.client].filter(Boolean).map(esc).join(' · ');
    if (who) lines.push(who);
    if (job.skills && job.skills.length) lines.push(esc(job.skills.slice(0, 12).join(', ')));

    if (draft && (draft.fit || draft.why || draft.price)) {
      lines.push('');
      if (draft.fit) {
        lines.push('Fit: <b>' + esc(draft.fit) + '</b>' + (draft.why ? ' — ' + esc(draft.why) : ''));
      } else if (draft.why) {
        lines.push(esc(draft.why));
      }
      if (draft.price) lines.push('Suggested price: <b>' + esc(draft.price) + '</b>');
    }

    if (draft && draft.bid) {
      lines.push('');
      lines.push('<b>Proposal</b>');
      lines.push(esc(draft.bid));
    } else if (draft && draft.error) {
      lines.push('');
      lines.push('Draft unavailable: ' + esc(draft.error));
    } else if (!draft || draft.missingKey) {
      lines.push('');
      lines.push('Add an OpenAI key in the extension to attach a proposal draft.');
    }

    return lines.join('\n');
  }

  function splitText(text, limit) {
    const size = limit || 3800;
    if (text.length <= size) return [text];
    const parts = [];
    let rest = text;
    while (rest.length > size) {
      let cut = rest.lastIndexOf('\n', size);
      if (cut < size * 0.5) cut = size;
      parts.push(rest.slice(0, cut));
      rest = rest.slice(cut).replace(/^\n+/, '');
    }
    if (rest) parts.push(rest);
    return parts;
  }

  function humanError(description) {
    const text = String(description || 'Telegram error');
    if (/unauthorized/i.test(text)) return 'Telegram rejected the bot token.';
    if (/chat not found/i.test(text)) return 'Telegram chat not found. Open the bot, send /start, then detect the chat again.';
    if (/bot was blocked/i.test(text)) return 'You blocked the bot in Telegram. Unblock it and try again.';
    if (/too many requests/i.test(text)) return 'Telegram is rate limiting the bot. The job will be retried.';
    return text.slice(0, 300);
  }

  function validToken(token) {
    return /^\d+:[A-Za-z0-9_-]{10,}$/.test(String(token || '').trim());
  }

  return {
    buildText: buildText,
    splitText: splitText,
    humanError: humanError,
    validToken: validToken,
    esc: esc
  };
});
