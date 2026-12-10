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

  function clip(text, limit) {
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (clean.length <= limit) return clean;
    let cut = clean.slice(0, limit - 1);
    const space = cut.lastIndexOf(' ');
    if (space > (limit - 1) * 0.7) cut = cut.slice(0, space);
    return cut.replace(/[.,;:\s]+$/, '') + '…';
  }

  function feedbackBits(job) {
    const raw = String(job.clientFeedback || '');
    const verified = !!job.paymentVerified || /payment verified|verified payment|pago verificado|pagamento verificado|método de pago verificado/i.test(raw);
    const rating = raw
      .replace(/payment verified|verified payment|pago verificado|pagamento verificado|método de pago verificado/ig, '')
      .replace(/[·|]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return { rating: rating, verified: verified };
  }

  function clock(ts) {
    const date = new Date(ts || Date.now());
    let hours = date.getHours();
    const minutes = date.getMinutes();
    const suffix = hours >= 12 ? 'PM' : 'AM';
    hours = hours % 12 || 12;
    const mm = minutes < 10 ? '0' + minutes : String(minutes);
    return hours + ':' + mm + ' ' + suffix;
  }

  function buildText(job) {
    const lines = ['🎯 <b>New Workana job</b>', ''];
    const title = String(job.title || 'Workana job').replace(/\s+/g, ' ').trim();
    lines.push('<b>' + esc(title) + '</b>');
    lines.push('');

    const money = [];
    if (job.published) money.push('🕐 ' + esc(job.published));
    if (job.budget) money.push('💰 ' + esc(job.budget));
    if (job.country) money.push('🌐 ' + esc(job.country));
    if (money.length) lines.push(money.join(' · '));

    const bits = feedbackBits(job);
    const client = [];
    if (job.client || bits.rating) {
      const name = job.client ? esc(job.client) : 'Client';
      client.push('⭐ ' + name + (bits.rating ? ' (' + esc(bits.rating) + ')' : ''));
    }
    if (job.bids != null && job.bids !== '') client.push('👥 ' + esc(String(job.bids)) + (Number(job.bids) === 1 ? ' bid' : ' bids'));
    if (bits.verified) client.push('✅ Verified');
    if (client.length) lines.push(client.join(' · '));

    const skills = (job.skills || []).map(function (skill) { return esc(skill); }).filter(Boolean).slice(0, 12);
    if (skills.length) lines.push('🛠 ' + skills.join(', '));

    const details = clip(job.description || job.spec || '', 500);
    if (details) {
      lines.push('');
      lines.push(esc(details));
    }
    if (job.note) {
      lines.push('');
      lines.push(esc(job.note));
    }
    if (job.sentToday != null && job.sentToday !== '' && Number.isFinite(Number(job.sentToday))) {
      lines.push('');
      lines.push('Sent today: ' + esc(String(Number(job.sentToday))) + ' · ' + esc(clock(job.sentAt)));
    }

    return lines.join('\n');
  }

  function keyboard(job) {
    const rows = [];
    if (job && job.url) rows.push([{ text: '🔗 Open on Workana', url: job.url }]);
    if (job && job.tgKey) rows.push([{ text: '✍️ Generate proposal', callback_data: 'g:' + job.tgKey }]);
    return rows.length ? { inline_keyboard: rows } : null;
  }

  function buildProposal(job, draft) {
    const lines = [];
    if (draft && draft.price) lines.push('<b>Suggested price:</b> ' + esc(draft.price));
    if (job && job.url) lines.push('<a href="' + escAttr(job.url) + '">Open on Workana</a>');
    if (draft && draft.bid) {
      if (lines.length) lines.push('');
      lines.push('<pre>' + esc(draft.bid) + '</pre>');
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
    buildProposal: buildProposal,
    keyboard: keyboard,
    splitText: splitText,
    humanError: humanError,
    validToken: validToken,
    esc: esc
  };
});
