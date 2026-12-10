'use strict';

const assert = require('assert');
const parse = require('../lib/parse.js');
const settings = require('../lib/settings.js');
const draft = require('../lib/draft.js');
const telegram = require('../lib/telegram.js');

if (typeof DOMParser === 'undefined') {
  const linkedom = require(process.env.LINKEDOM || 'linkedom');
  global.DOMParser = linkedom.DOMParser;
}

function eq(actual, expected, label) {
  assert.strictEqual(actual, expected, label + ' — got ' + JSON.stringify(actual));
}

eq(parse.ageMinutes('Published: 2 hours ago'), 120, 'hours');
eq(parse.ageMinutes('5 minutes ago'), 5, 'minutes');
eq(parse.ageMinutes('hace 3 horas'), 180, 'spanish hours');
eq(parse.ageMinutes('há 10 minutos'), 10, 'portuguese minutes');
eq(parse.ageMinutes('just now'), 0, 'just now');
eq(parse.ageMinutes('Yesterday'), 1440, 'yesterday');
eq(parse.ageMinutes('2 days ago'), 2880, 'days');
eq(parse.ageMinutes(''), null, 'empty age');

assert.deepStrictEqual(parse.moneyNumbers('USD 100 - 250'), [100, 250]);
assert.deepStrictEqual(parse.moneyNumbers('Less than USD 15 / hour'), [15]);
assert.deepStrictEqual(parse.moneyNumbers('USD 1,000 - 2,500'), [1000, 2500]);
assert.deepStrictEqual(parse.moneyNumbers('USD 1.000'), [1000]);
assert.deepStrictEqual(parse.moneyNumbers('USD 15.50'), [15.5]);

const base = settings.normalize({
  includeKeywords: 'React, node',
  excludeKeywords: 'crypto',
  maxBids: '20',
  minBudget: '40',
  maxBudget: '300',
  maxAgeMinutes: '180'
});

function job(extra) {
  return Object.assign({
    id: 'react-dashboard',
    title: 'React dashboard',
    description: 'Build a small React and Node dashboard.',
    skills: ['React'],
    budget: 'USD 100 - 250',
    bids: 4,
    published: '20 minutes ago',
    country: 'Brazil',
    spec: ''
  }, extra);
}

eq(parse.passesFilters(job(), base, 'full'), 'allow', 'matching job');
eq(parse.passesFilters(job({ title: 'Logo design', description: 'A paper logo.', skills: ['Illustrator'] }), base, 'listing'), 'need-detail', 'keyword missing on listing');
eq(parse.passesFilters(job({ title: 'Logo design', description: 'A paper logo.', skills: ['Illustrator'] }), base, 'full'), 'reject', 'keyword missing in full text');
eq(parse.passesFilters(job({ description: 'React crypto wallet' }), base, 'full'), 'reject', 'excluded word');
eq(parse.passesFilters(job({ bids: 40 }), base, 'full'), 'reject', 'too many bids');
eq(parse.passesFilters(job({ budget: 'USD 10 - 20' }), base, 'full'), 'reject', 'budget too low');
eq(parse.passesFilters(job({ budget: 'USD 100 - 250', published: '2 days ago' }), base, 'full'), 'reject', 'too old');
eq(parse.passesFilters(job({ title: 'Corrección de estilo', description: 'correccion de un texto', skills: [] }), settings.normalize({ includeKeywords: 'correccion' }), 'full'), 'allow', 'accent fold');

const normalized = settings.normalize({ pollSeconds: 3, searchUrls: ['https://www.workana.com/jobs?language=es&foo=1', 'not a url'] });
eq(normalized.pollSeconds, 10, 'poll floor');
eq(normalized.searchUrls.length, 1, 'drops invalid urls');
eq(normalized.searchUrls[0], 'https://www.workana.com/jobs?language=es&foo=1', 'keeps valid search');
assert.throws(function () {
  settings.searchUrlsFromText('https://example.com/jobs');
}, /Workana/);

const html = `
<div id="projects">
  <div class="project-item js-project">
    <div class="project-header">
      <h2 class="project-title"><span><a href="/job/react-dashboard-fix"><span title="React dashboard fix">React dashboard...</span></a></span></h2>
    </div>
    <div class="project-body">
      <div class="project-main-details"><span class="date">Published: 12 minutes ago</span> <span class="bids">Bids: 3</span></div>
      <div class="html-desc"><p>Fix the React dashboard build and ship the API.</p><a href="#">View more</a></div>
      <div class="skills"><a class="skill" href="/jobs?skills=react">React</a><a class="skill" href="/jobs?skills=node">Node.js</a><a href="#">+</a></div>
    </div>
    <div class="project-author"><span class="author-info"><button><span>A. B.</span></button></span><span class="country-name"><a>Brazil</a></span><span class="rating"><span class="profile-stars"><span class="stars-bg" title="4.80 of 5.00"></span></span></span></div>
    <div class="project-actions"><p class="budget"><span class="values"><span>USD 100 - 250</span><button>i</button></span></p></div>
  </div>
</div>`;

const listing = parse.parseListing(html);
eq(listing.hasList, true, 'has list');
eq(listing.jobs.length, 1, 'one job');
const found = listing.jobs[0];
eq(found.id, 'react-dashboard-fix', 'id');
eq(found.title, 'React dashboard fix', 'full title');
eq(found.url, 'https://www.workana.com/job/react-dashboard-fix', 'url');
eq(found.published, '12 minutes ago', 'published');
eq(found.bids, 3, 'bids');
eq(found.budget, 'USD 100 - 250', 'budget');
eq(found.description.includes('View more'), false, 'view more stripped');
eq(found.description.includes('React dashboard'), true, 'description kept');
assert.deepStrictEqual(found.skills, ['React', 'Node.js']);
eq(found.country, 'Brazil', 'country');
eq(found.client, 'A. B.', 'client');
eq(found.clientFeedback, '4.80 of 5.00', 'client rating');

const detailHtml = `
<article>
  <h1>React dashboard fix for the billing page</h1>
  <div class="expander">The full brief asks for a React billing dashboard and a Node API.</div>
  <p class="mt20">Category <b>IT &amp; Programming</b></p>
  <div class="skills"><a class="skill" href="/jobs?skills=react">React</a></div>
  <h4 class="budget">Open</h4>
</article>`;
const detail = parse.parseDetail(detailHtml);
eq(detail.title.includes('billing'), true, 'detail title');
eq(detail.description.includes('full brief'), true, 'detail body');
eq(detail.budget, '', 'open budget ignored');
const merged = parse.mergeDetail(found, detail);
eq(merged.title, 'React dashboard fix for the billing page', 'merged title');
eq(merged.budget, 'USD 100 - 250', 'listing budget kept');
eq(merged.description.includes('full brief'), true, 'full description');

const api = parse.parseListingJson({
  results: {
    resultDescription: { count: 1 },
    results: [{
      slug: 'react-dashboard-fix',
      title: '<a href="/job/react-dashboard-fix"><span title="React dashboard fix">React dashboard...</span></a>',
      description: 'Fix the React dashboard.<br/>Category: <strong>IT &amp; Programming</strong>',
      budget: 'USD 100 - 250',
      totalBids: 'Bids: 3',
      publishedDate: 'Published: 12 minutes ago',
      authorName: 'A. B.',
      country: '<span class="country-name"><a href="/jobs?country=BR">Brazil</a></span>',
      rating: { value: 4.8, label: '4.80 of 5.00' },
      hasVerifiedPaymentMethod: true,
      popoverContent: '<h4><strong>A. B.</strong></h4><p>To find out more about this client, log into Workana.</p>',
      skills: [{ anchorText: 'React' }, { anchorText: 'Node.js' }, { anchorText: '+' }],
      isSearchFeatured: false,
      isHourly: false
    }]
  }
});
eq(api.hasList, true, 'json list');
eq(api.jobs.length, 1, 'json job count');
eq(api.jobs[0].id, 'react-dashboard-fix', 'json id');
eq(api.jobs[0].title, 'React dashboard fix', 'json title');
eq(api.jobs[0].url, 'https://www.workana.com/job/react-dashboard-fix', 'json url');
eq(api.jobs[0].bids, 3, 'json bids');
eq(api.jobs[0].published, '12 minutes ago', 'json published');
eq(api.jobs[0].country, 'Brazil', 'json country');
eq(api.jobs[0].clientFeedback, '4.80 of 5.00 · Payment verified', 'json client feedback');
eq(api.jobs[0].description.includes('IT & Programming'), true, 'json description decoded');
assert.deepStrictEqual(api.jobs[0].skills, ['React', 'Node.js']);
eq(parse.parseListingJson({ results: { results: [] } }).hasList, true, 'empty json list is valid');
eq(parse.parseListingJson({ results: { results: [] } }).jobs.length, 0, 'empty json has no jobs');
eq(parse.parseListingJson({ nope: true }).hasList, false, 'json without jobs');

const empty = parse.parseListing('<html><title>Just a moment...</title><body>challenge</body></html>');
eq(empty.hasList, false, 'cloudflare page is not a list');
eq(empty.jobs.length, 0, 'no jobs on challenge');

const messages = draft.buildMessages(settings.normalize({
  proposalLanguage: 'es',
  profile: { name: 'Ana', skills: 'React', notes: 'Start this week' }
}), found);
eq(messages.length, 2, 'two messages');
eq(messages[0].content.includes('real developer, not an AI'), true, 'proposal prompt');
eq(messages[0].content.includes('Do not insert a line break'), true, 'no line break rule');
eq(messages[0].content.includes('Spanish'), true, 'language rule');
eq(messages[1].content.includes('Ana'), true, 'profile included');

const read = draft.readDraft('I will fix the billing dashboard first.\nThen I can start this week with React.', found, '');
eq(read.bid.includes('\n'), false, 'bid is one paragraph');
eq(read.bid.includes('billing dashboard'), true, 'bid text kept');
const readJson = draft.readDraft('{"bid":"I will fix the billing dashboard first, then the API, and I can start this week with React.","price":"USD 180","fit":"High","why":"React is in the profile."}', found, '');
eq(readJson.fit, 'high', 'fit normalized');
eq(readJson.price, 'USD 180', 'model price');
eq(draft.fallbackPrice({ budget: 'USD 100 - 250' }, ''), 'USD 175', 'mid budget');
eq(draft.fitAllowed('low', 'medium'), false, 'fit gate');
eq(draft.fitAllowed('', 'high'), true, 'missing fit still sends');

const text = telegram.buildText({
  title: 'Fix <b>billing</b>',
  url: 'https://www.workana.com/job/react-dashboard-fix',
  budget: 'USD 100 - 250',
  bids: 3,
  published: '12 minutes ago',
  country: 'Brazil',
  client: 'A. B.',
  clientFeedback: '4.80 of 5.00 · Payment verified',
  description: 'A'.repeat(520),
  skills: ['React', 'Node.js']
});
eq(text.includes('<b>billing</b>'), false, 'title escaped');
eq(text.includes('<b>Fix &lt;b&gt;billing&lt;/b&gt;</b>'), true, 'escaped title visible');
eq(text.includes('New Workana job'), true, 'card header');
eq(text.includes('🕐 12 minutes ago'), true, 'posted age');
eq(text.includes('💰 USD 100 - 250'), true, 'budget line');
eq(text.includes('🌐 Brazil'), true, 'country line');
eq(text.includes('⭐ A. B. (4.80 of 5.00)'), true, 'client rating');
eq(text.includes('👥 3 bids'), true, 'bid count');
eq(text.includes('✅ Verified'), true, 'payment verified');
eq(text.includes('🛠 React, Node.js'), true, 'needed skills');
eq(text.includes('A'.repeat(400)), true, 'job details included');
eq(text.includes('A'.repeat(501)), false, 'job details stay within 500 chars');
eq(text.includes('billing dashboard'), false, 'proposal stays out of telegram');
const stamped = telegram.buildText({
  title: 'Hello',
  sentToday: 117,
  sentAt: new Date(2026, 11, 10, 15, 24, 0).getTime()
});
eq(stamped.includes('Sent today: 117 · 3:24 PM'), true, 'sent today and time');
const keys = telegram.keyboard({ url: 'https://www.workana.com/job/react-dashboard-fix', tgKey: 'abc123' });
eq(keys.inline_keyboard[0][0].text, '🔗 Open on Workana', 'open button');
eq(keys.inline_keyboard[0][0].url, 'https://www.workana.com/job/react-dashboard-fix', 'open url');
eq(keys.inline_keyboard[1][0].callback_data, 'g:abc123', 'generate button');
const proposal = telegram.buildProposal({ url: 'https://www.workana.com/job/react-dashboard-fix' }, { price: 'USD 180', bid: 'I can start this week.' });
eq(proposal.includes('Suggested price:'), true, 'suggested price');
eq(proposal.includes('<pre>I can start this week.</pre>'), true, 'copyable proposal');
eq(telegram.validToken('123456:abcDEF_ghij-12345'), true, 'token shape');
eq(telegram.validToken('nope'), false, 'bad token');
eq(telegram.humanError('Bad Request: chat not found').includes('/start'), true, 'chat help');
eq(telegram.splitText('a'.repeat(8000), 3800).length, 3, 'long message splits');

console.log('logic tests passed');
