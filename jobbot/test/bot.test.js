const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { classify, region, salaryFromText, salaryCheck } = require('../lib/match');
const { answer, choose } = require('../lib/answers');
const { Ledger } = require('../lib/ledger');
const { message } = require('../lib/report');
const { run, logApplied, takeLock } = require('../bot');

const cfg = { dailyLimit: 7, reapplyAfterDays: 30, maxPerCompanyPerRun: 99, maxSnagsPerRun: 20, maxBlockedPerRun: 7, minAnnual: 120000, minAnnualTop: 130000, relocateAbove: 180000, minHourly: 70, usdPer: { USD: 1 }, excludeCompanies: ['stripe'], greenhouseBoards: ['x'] };
const profile = { firstName: 'Test', lastName: 'Person', email: 't@example.com', phone: '555', usCitizen: true, hispanic: false, disabled: false, race: 'black or african american', country: 'United States', location: 'New York',
  resumes: { ai: { file: 'cv.pdf' }, operations: { file: 'cv.pdf' }, compliance: { file: 'cv.pdf' }, retention: { file: 'cv.pdf', hold: 'placeholder', fallback: 'operations' } } };
const usJob = { region: 'NY' };

test('picks resume by role and rejects wrong roles', () => {
  const r = (title) => classify({ title, location: 'New York' })?.resume;
  assert.equal(r('AI Program Lead'), 'ai');
  assert.equal(r('Collections Manager'), 'compliance');
  assert.equal(r('Customer Success Manager'), 'retention');
  assert.equal(r('Credit Risk Manager'), 'operations');
  assert.equal(r('Senior AI Engineer'), undefined);
});
test('regions', () => {
  assert.equal(region('New York, NY'), 'NY');
  assert.equal(region('Austin, TX'), 'US');
  assert.equal(region('London, UK'), 'EU');
  assert.equal(region('Bangalore, India'), null);
});
test('salary floor', () => {
  const ok = (t) => salaryCheck(salaryFromText(t), cfg).ok;
  assert.ok(ok('pay is $135,000 - $180,000'));
  assert.ok(ok('$140k–$170k'));
  assert.ok(ok('$75 - $90 per hour'));
  assert.ok(ok('$120,000 - $180,000'));
  assert.ok(!ok('$110,000 - $180,000'));
  assert.ok(!ok('$120,000 - $125,000'));
  const read = (t) => salaryFromText(t).map((r) => [r.min, r.max, r.unit]);
  assert.deepEqual(read('range for this role is $86,700/year to $102,000/year in Denver'), [[86700, 102000, 'year']]);
  assert.deepEqual(read('is $104,762.50/year to $123,250/year in Denver'), [[104762, 123250, 'year']]);
  assert.deepEqual(read('is $20.95/hr to $23.84/hr in Denver'), [[20, 23, 'hour']]);
  assert.deepEqual(read('between $106,930/yr to $135,235/yr'), [[106930, 135235, 'year']]);
  assert.deepEqual(read('💰£28,100 - £35,525 + awards'), [[28100, 35525, 'year']]);
  assert.deepEqual(read('💶 Starting at €54,000 + incentive awards'), [[54000, 54000, 'year']]);
  assert.deepEqual(read('Monthly contribution up to $200 to help you pay off your student loans'), []);
  const at = (t, l) => salaryCheck(salaryFromText(t), cfg, l).ok;
  assert.ok(!at('$140,000 - $170,000', 'Austin, TX'));
  assert.ok(at('$140,000 - $190,000', 'Austin, TX'));
  assert.ok(at('$140,000 - $170,000', 'Remote - USA'));
  assert.ok(!ok('$50 - $60 per hour'));
  assert.ok(!ok('competitive'));
  assert.ok(!ok('we raised $200 - $300 million'));
});
test('work authorization answers are truthful', () => {
  const t = (q, j = usJob) => answer(q, profile, j)?.text;
  assert.equal(t('Are you legally authorized to work in the United States?'), 'Yes');
  assert.equal(t('Will you now or in the future require visa sponsorship?'), 'No');
  assert.equal(t('Will you now or in the future require sponsorship for employment visa status to work legally for us?'), 'No');
  assert.equal(t('Are you authorized to work in the US without sponsorship?'), 'Yes');
  assert.equal(t('Are you authorized to work, and will you require sponsorship?'), undefined);
  assert.equal(t('Will you require sponsorship?', { region: 'EU' }), undefined);
  assert.equal(t('Do you have the right to work in the UK?'), undefined);
});
test('company-specific answers stay with that company', () => {
  const p = { ...profile, customAnswers: [{ company: 'Figma', question: '^why', answer: 'Because' }] };
  assert.equal(answer('Why us?', p, { ...usJob, company: 'Figma' }).text, 'Because');
  assert.equal(answer('Why us?', p, { ...usJob, company: 'Brex' }), null);
});
test('matches short and long race options', () => {
  const a = answer('How would you describe your race?', { ...profile, race: 'black or african american' }, usJob);
  const { choose } = require('../lib/answers');
  assert.equal(choose(['White', 'Black (including African-American)'], a), 1);
  assert.equal(choose(['White', 'Black/African American'], a), 1);
  assert.equal(choose(['White', 'Asian'], a), -1);
});
test('saved answers can be limited to a region', () => {
  const p = { ...profile, customAnswers: [{ company: 'Acme', region: 'NY', question: '^are you willing to work from the office', answer: 'Yes' }] };
  const q = 'Are you willing to work from the office(s) listed on the job description?';
  assert.equal(answer(q, p, { company: 'Acme', region: 'NY' }).text, 'Yes');
  assert.equal(answer(q, p, { company: 'Acme', region: 'US' }), null);
});
test('reads a Built In job page', () => {
  const { parseBuiltInJob } = require('../lib/sources');
  const d = { '@type': 'JobPosting', title: 'Credit &amp; Risk Manager', hiringOrganization: { name: 'A' }, jobLocation: { address: { addressLocality: 'New York' } }, baseSalary: { currency: 'USD', value: { minValue: 140000, maxValue: 150000, unitText: 'YEAR' } } };
  const j = parseBuiltInJob(`<script type="application/ld&#x2B;json">${JSON.stringify(d)}</script>`, 'u');
  assert.equal(j.title, 'Credit & Risk Manager');
  assert.ok(salaryCheck(j.ranges, cfg).ok);
});
test('office, relocation, employer and Europe answers', () => {
  const p = { ...profile, maxOfficeDays: 3, relocateAbove: 180000, europeNeedsSponsorship: true, pastEmployers: ['Yelp'] };
  const t = (q, j = {}) => answer(q, p, { region: 'NY', company: 'Figma', payTop: 150000, ...j })?.text;
  assert.equal(t('Can you work from our New York office three days a week?'), 'Yes');
  assert.equal(t('Are you open to working in our office 25% of the time?'), 'Yes');
  assert.equal(t('Can you come into the office four days a week?'), undefined);
  assert.equal(t('Can you work in our Chicago office 2 days a week?'), undefined);
  assert.equal(t('Are you open to relocation for this role?'), undefined);
  assert.equal(t('Are you open to relocation for this role?', { payTop: 200000 }), 'Yes');
  assert.equal(t('Have you ever worked for Figma before?'), 'No');
  assert.equal(t('Have you ever worked for Yelp before?', { company: 'Yelp' }), 'Yes');
  assert.equal(t('Have you worked for or interviewed at Figma?'), undefined);
  assert.equal(t('Agreement to Arbitrate'), undefined);
  assert.equal(t('Will you require visa sponsorship?', { region: 'EU' }), 'Yes');
  assert.equal(t('Do you have the right to work in the UK?', { region: 'EU' }), 'No');
});
test('matches differently worded options', () => {
  const { choose } = require('../lib/answers');
  const p = { ...profile, pastEmployers: ['Yelp'] };
  assert.equal(choose(['I have been employed at Affirm as an intern', 'I have not previously been employed at Affirm'], answer('Have you previously been employed at Affirm?', p, { company: 'Affirm', region: 'NY' })), 1);
  assert.equal(choose(['White', 'Black/African American'], answer('Race/ethnicity', p, usJob)), 1);
  assert.equal(choose(['White', 'Black or African American'], answer('Race', p, usJob)), 1);
});
test('cover letter fills in the job and picks matching strengths', () => {
  const { compose } = require('../lib/letter');
  const b = (heading, match) => ({ heading, match, families: [], text: 't' });
  const content = { greeting: 'Dear {company}', intro: '{title} at {company}: {focus}', leadIn: '', focus: { ai: 'F' }, companyReasons: { Acme: 'special' }, defaultReason: 'd', closing: '',
    strengths: [b('A', 'zzz'), b('B', 'fraud'), b('C', 'loan'), b('D', 'credit')] };
  const l = compose({ company: 'Acme, Inc', title: 'Fraud Lead (New York)', text: 'loan credit loan' }, 'ai', content);
  assert.equal(l.intro, 'Fraud Lead at Acme: F');
  assert.deepEqual(l.strengths.map((x) => x.heading), ['B', 'C', 'D']);
  assert.equal(l.why, 'special');
  assert.throws(() => compose({ company: 'A', title: 'T' }, 'nope', content), /focus/);
});
test('uses the New York range when ranges vary by state', () => {
  const pay = 'USA base pay range (CA, WA, NY, NJ, CT) per year: $130,000 - $180,000 USA base pay range (all other U.S. states) per year: $115,000 - $165,000';
  assert.deepEqual(salaryCheck(salaryFromText(pay), cfg, 'Remote US'), { ok: true, top: 180000 });
});
test('jobs with no listed salary are allowed, after jobs with known pay', async () => {
  const c = { ...cfg, applyIfSalaryUnlisted: true };
  assert.ok(salaryCheck([], c, 'Denver, CO').ok);
  assert.ok(!salaryCheck(salaryFromText('$90,000 - $100,000'), c).ok);
  const jobs = [['Credit Operations Risk Manager', 'New York, NY'], ['Operations Manager', 'Remote US'], ['Risk Operations Specialist', 'Denver, CO']]
    .map(([title, location], id) => ({ id, board: 'acme', company: `Acme${id}`, title, location, text: '', url: '' }));
  const r = await run({ cfg: c, profile, submit: false, dir: '', ledger: new Ledger('/nonexistent'),
    sources: { greenhouse: async (b) => (b === cfg.greenhouseBoards[0] ? jobs : []), salaryOf: async (j) => (j.id === 1 ? [{ min: 150000, max: 160000, currency: 'USD', unit: 'year' }] : []) } });
  assert.deepEqual(r.planned.map((x) => x.job.id), [1, 0, 2]);
  assert.match(r.planned[1].why, /salary not listed/);
});
test('job links limit the run to those jobs', async () => {
  const jobs = [1, 2].map((id) => ({ id, board: 'acme', company: 'Acme', title: `Office Helper ${id}`, location: 'Remote US', text: '', url: '' }));
  const r = await run({ cfg, profile, submit: false, dir: '', ledger: new Ledger('/nonexistent'), links: ['https://job-boards.greenhouse.io/acme/jobs/2', 'https://job-boards.greenhouse.io/acme/jobs/9'],
    sources: { greenhouse: async () => jobs, salaryOf: async () => [] } });
  assert.deepEqual(r.planned.map((x) => x.job.id), [2]);
  assert.match(r.errors[0], /9 is no longer listed/);
});
test('agreements, salary, non-compete and interviews', () => {
  const p = { ...profile, acceptPrivacyNotices: true, certifyTruthful: true, salaryExpectation: 150000, nonCompete: false, neverInterviewedAt: ['figma'] };
  const t = (q, company = 'Figma', who = p) => answer(q, who, { region: 'NY', company })?.text;
  assert.equal(t('I have read the Candidate Privacy Notice'), 'Yes');
  assert.equal(t('I certify that the information provided is true and accurate'), 'Yes');
  assert.equal(t('I have read the Candidate Privacy Notice', 'Figma', profile), undefined);
  assert.equal(t('Please confirm receipt of the Privacy Notice and US Arbitration Agreement'), undefined);
  assert.equal(t('Do you consent to a background check?'), undefined);
  assert.equal(t('What are your salary expectations for this role?'), '$150,000');
  assert.equal(t('What is your current salary?'), undefined);
  assert.equal(t('Are you subject to a non-compete agreement?'), 'No');
  assert.equal(t('Have you ever interviewed at Figma before?'), 'No');
  assert.equal(t('Have you ever interviewed at Acme before?', 'Acme'), undefined);
});
test('logging your own application blocks repeats but not the daily limit', async () => {
  const l = new Ledger(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'jb-')), 'l.json'));
  const job = { id: 3, company: 'Acme', title: 'Ops Lead', url: '' };
  await logApplied(['https://job-boards.greenhouse.io/acme/jobs/3'], l, { greenhouse: async () => [job] });
  assert.ok(l.recentlyApplied(job, 30, true));
  assert.equal(l.countToday(), 0);
});
test('earlier applications count toward the 30-day rule', () => {
  const now = () => Date.parse('2026-12-28T12:00:00Z');
  const l = new Ledger('/nonexistent', now, [{ company: 'Acme', title: 'Ops Lead', appliedAt: '2026-12-10T00:00:00Z' }, { company: 'Acme', title: 'Old Job', appliedAt: '2026-11-01T00:00:00Z' }]);
  assert.ok(l.recentlyApplied({ company: 'Acme', title: 'Ops Lead' }, 30, true));
  assert.ok(!l.recentlyApplied({ company: 'Acme', title: 'Old Job' }, 30));
  assert.equal(l.countToday(), 0);
});
test('30-day rule', () => {
  let now = Date.parse('2026-12-01T12:00:00Z');
  const l = new Ledger(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'jb-')), 'l.json'), () => now);
  const job = { company: 'A', title: 'Ops Manager', url: '' };
  l.start(job, 'ai');
  now += 29 * 86400000;
  assert.ok(l.recentlyApplied(job, 30));
  now += 86400000;
  assert.ok(!l.recentlyApplied(job, 30));
});

const form = (extra) => `<form action="/confirmation" method="get">
<label for=f>First Name *</label><input id=f name=f required><label for=e>Email *</label><input id=e name=e required>
<label for=r>Resume</label><input type=file id=resume name=resume><label for=cover>Cover Letter</label><input type=file id=cover name=cover>
<label for=s>Will you require sponsorship? *</label><select id=s name=s required><option value="">Select</option><option>Yes</option><option>No</option></select>
<fieldset><legend>Race</legend><label><input type=radio name=race value=w>White</label><label><input type=radio name=race value=b>Black or African American</label></fieldset>
<label id=vl>Veteran status</label><input role=combobox aria-labelledby=vl onclick="o.hidden=false"><div id=o hidden><div role=option onclick="v.value=this.innerText;o.hidden=true">I don't wish to answer</div></div><input type=hidden id=v name=vet>
${extra}<button>Submit application</button></form>`;

test('jobs waiting on answers do not block ready ones', async () => {
  const jobs = [...Array(30).keys()].map((i) => ({ id: i, company: 'Same Co', title: `Credit Manager ${i}`, location: 'New York', text: i < 29 ? 'credit risk' : '', url: '' }));
  const r = await run({ cfg: { ...cfg, maxPerCompanyPerRun: 2 }, profile, submit: false, dir: '', ledger: new Ledger('/nonexistent'),
    sources: { greenhouse: async () => jobs, salaryOf: async () => [{ min: 150000, max: 160000, currency: 'USD', unit: 'year' }], requiredQuestions: async (j) => (j.id < 29 ? ['Why us?'] : []) } });
  assert.deepEqual(r.planned.map((x) => x.job.id), [29]);
  assert.equal(r.snags.length, 20);
});
test('end to end on a mock form: limit, snags, no repeats', async () => {
  const hits = [];
  const srv = http.createServer((q, s) => {
    s.setHeader('content-type', 'text/html');
    if (q.url.startsWith('/confirmation')) { hits.push(new URL(q.url, 'http://x').searchParams); return s.end('Thank you for applying'); }
    s.end(form(q.url === '/0' ? '<label for=w>Why us? *</label><textarea id=w required></textarea>' : ''));
  }).listen(0);
  const base = `http://127.0.0.1:${srv.address().port}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jb-'));
  fs.writeFileSync(path.join(dir, 'cv.pdf'), 'x');
  const jobs = [...Array(12).keys()].map((i) => ({ id: i, company: `Co${i}`, title: 'Credit Operations Manager', location: 'New York', text: '', url: `${base}/${i}`, applyUrl: `${base}/${i}` }));
  jobs.push({ ...jobs[1], company: 'Stripe' });
  const go = () => run({ cfg, profile, ledger: new Ledger(path.join(dir, 'l.json')), submit: true, dir, makeLetter: async () => path.join(dir, 'cv.pdf'),
    sources: { greenhouse: async () => jobs, salaryOf: async () => [{ min: 150000, max: 160000, currency: 'USD', unit: 'year' }] },
    launch: () => require('playwright').chromium.launch() });
  try {
    const a = await go();
    assert.equal(a.applied.length, 7);
    assert.match(a.blocked[0].why, /Why us/);
    assert.equal(hits.length, 7);
    assert.equal(hits[0].get('s'), 'No');
    assert.equal(hits[0].get('resume'), 'Test_Person_Resume.pdf');
    assert.equal(hits[0].get('cover'), 'Test_Person_Cover_Letter.pdf');
    assert.equal(hits[0].get('race'), 'b');
    assert.match(hits[0].get('vet'), /wish/);
    assert.equal((await go()).applied.length, 0);
    assert.equal(hits.length, 7);
  } finally { srv.close(); }
});

test('reloads and refills when the page wipes the answers', async () => {
  for (const wipes of [1, 9]) {
    let views = 0;
    const srv = http.createServer((q, s) => {
      s.setHeader('content-type', 'text/html');
      if (q.url.startsWith('/confirmation')) return s.end('Thank you for applying');
      if (q.method === 'GET') views++;
      s.end(form('') + (views <= wipes ? '<script>setInterval(() => document.querySelectorAll("input[type=text],input[type=email],input:not([type]),textarea").forEach((e) => { e.value = ""; }), 20)</script>' : ''));
    }).listen(0);
    const url = `http://127.0.0.1:${srv.address().port}/acme`;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jb-'));
    fs.writeFileSync(path.join(dir, 'cv.pdf'), 'x');
    const job = { id: 5, board: 'acme', company: 'Acme', title: 'Credit Manager', location: 'New York', text: '', url, applyUrl: url };
    const ledger = new Ledger(path.join(dir, 'l.json'));
    try {
      const r = await run({ cfg, profile, ledger, submit: true, dir, sources: { greenhouse: async () => [job], salaryOf: async () => [{ min: 150000, max: 160000, currency: 'USD', unit: 'year' }] },
        launch: () => require('playwright').chromium.launch() });
      assert.equal(r.applied.length, wipes === 1 ? 1 : 0);
      if (wipes === 9) { assert.match(r.blocked[0].why, /kept clearing.*try again next run/); assert.equal(views, 3); assert.equal(ledger.countToday(), 0); }
    } finally { srv.close(); }
  }
});
test('human checks: waits when visible, otherwise reports not submitted', async () => {
  const srv = http.createServer((q, s) => {
    s.setHeader('content-type', 'text/html');
    s.end(q.url.startsWith('/check') ? 'Enter the security code<script>setTimeout(() => { document.body.innerText = "Thank you for applying"; }, 1500)</script>' : form('').replace('/confirmation', '/check'));
  }).listen(0);
  const url = `http://127.0.0.1:${srv.address().port}/acme`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jb-'));
  fs.writeFileSync(path.join(dir, 'cv.pdf'), 'x');
  const job = { id: 5, board: 'acme', company: 'Acme', title: 'Credit Manager', location: 'New York', text: '', url, applyUrl: `${url}#x` };
  const go = (extra) => run({ cfg, profile, ledger: new Ledger(path.join(dir, 'l.json')), submit: true, dir, makeLetter: async () => path.join(dir, 'cv.pdf'), ...extra,
    sources: { greenhouse: async () => [job], salaryOf: async () => [{ min: 150000, max: 160000, currency: 'USD', unit: 'year' }] },
    launch: () => require('playwright').chromium.launch() });
  try {
    const a = await go({});
    assert.match(a.blocked[0].why, /NOT submitted.*code/);
    const msg = message(a);
    assert.match(msg.subject, /0 applied, 1 to apply by hand/);
    assert.ok(msg.text.includes(`Link: ${url}`));
    assert.equal(msg.attachments.length, 1);
    assert.equal(new Ledger(path.join(dir, 'l.json')).countToday(), 0); // doesn't use up the limit
    assert.equal((await go({})).blocked.length, 0); // the daily run does not retry it
    const c = await go({ links: ['https://job-boards.greenhouse.io/acme/jobs/5'], humanWaitMs: 8000 });
    assert.equal(c.applied.length, 1);
  } finally { srv.close(); }
});

const page = (html, after) => http.createServer((q, s) => {
  s.setHeader('content-type', 'text/html');
  if (q.method === 'POST' && q.url.includes('parseResume')) return setTimeout(() => s.end('{}'), 300);
  if (q.url === '/graphql') return s.end(html.includes('UPLOAD-FAILS') ? '{"errors":[1]}' : '{}');
  s.end(/^\/(thanks|check)/.test(q.url) ? after(new URL(q.url, 'http://x').searchParams) : html);
});
const field = (id, title, inner, req = true) => `<div class="ashby-application-form-field-entry" data-field-path="${id}"><label class="ashby-application-form-question-title ${req ? '_required_x' : ''}" for="${id}">${title}</label>${inner}</div>`;
const ashbyForm = (extra = '') => `<form action="/thanks">
${field('n', 'Legal Name', '<input id=n name=n required>')}
${field('p', 'Phone', '<input id=p name=p required><label><input type=radio name=smsConsent value=y>Yes - I consent</label><label><input type=radio name=smsConsent value=n>No - I do not consent</label>')}
${field('loc', 'Location', '<input role=combobox oninput="o.hidden=false"><div id=o hidden><div role=option onclick="lv.value=1;o.hidden=true">New York, New York, United States</div></div><input type=hidden id=lv name=loc>')}
${field('r', 'Resume', `<input type=file id=_systemfield_resume name=resume required onchange="fetch('/graphql',{method:'POST',body:JSON.stringify({variables:{fileHandle:'h'}})})">`)}
${field('v', 'Will you now or in the future require sponsorship?', '<div class="ashby-application-form-input-yesno"><button type=button onclick="vv.value=1">Yes</button><button type=button onclick="vv.value=0">No</button><input type=checkbox style="display:none"></div><input type=hidden id=vv name=v>')}
${extra}<button>Submit Application</button></form>`;
const leverForm = `<form action="/thanks"><ul>
<li class="application-question"><label><div class="application-label">Resume/CV ✱</div><input type=file name=resume id=resume-upload-input onchange="fetch('/parseResume',{method:'POST'}).then(()=>{nm.value='WRONG'})"></label></li>
<li class="application-question"><label><div class="application-label">Full name ✱</div><input name=name id=nm required></label></li>
<li class="application-question"><label><div class="application-label">Current location</div><input name=location id=location-input oninput="d.hidden=false"><div id=d hidden class=dropdown-location onclick="sel.value='ny';event.preventDefault()">New York, NY, USA</div><input type=hidden id=sel name=sel></label></li>
<li class="application-question custom-question"><div class="application-label">Are you legally authorized to work in the US?<span>✱</span></div><label><input type=radio name=c1 value=y required>Yes</label><label><input type=radio name=c1 value=n required>No</label></li>
</ul><button>Submit application</button></form>`;
async function viaForm(kind, html, extra = {}, after = () => 'Your application was successfully submitted.') {
  const sent = [];
  const srv = page(html, (p) => { sent.push(p); return after(p); }).listen(0);
  const url = `http://127.0.0.1:${srv.address().port}/apply`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jb-'));
  fs.writeFileSync(path.join(dir, 'cv.pdf'), 'x');
  const job = { id: 'a', kind, board: 'acme', company: 'Acme', title: 'Credit Manager', location: 'New York', text: '', url, applyUrl: url, ranges: [] };
  const asks = {};
  try {
    const r = await run({ cfg: { ...cfg, applyIfSalaryUnlisted: true, greenhouseBoards: [], ashbyBoards: kind === 'ashby' ? { acme: 'Acme' } : {}, leverBoards: kind === 'lever' ? { acme: 'Acme' } : {} }, profile: { ...profile, location: 'New York' },
      ledger: new Ledger(path.join(dir, 'l.json')), submit: true, dir, asks, sources: { [kind]: async () => [job], salaryOf: async () => [] }, launch: () => require('playwright').chromium.launch(), ...extra });
    return { r, sent, asks: asks[url] };
  } finally { srv.close(); }
}
test('fills an Ashby form, declining text messages', async () => {
  const { r, sent } = await viaForm('ashby', ashbyForm());
  assert.equal(r.applied.length, 1, JSON.stringify([r.blocked, r.snags, r.errors]));
  assert.deepEqual(['n', 'smsConsent', 'loc', 'v'].map((k) => sent[0].get(k)), ['Test Person', 'n', '1', '0']);
});
test('an Ashby question without an answer is reported before anything is uploaded', async () => {
  const { r, sent, asks } = await viaForm('ashby', ashbyForm(field('w', 'Why Acme?', '<textarea id=w></textarea>')));
  assert.equal(sent.length, 0);
  assert.match(r.snags[0].why, /needs your answer: Why Acme\?$/);
  assert.ok(asks.includes('Will you now or in the future require sponsorship?'));
});
test('never submits an Ashby form when the resume did not upload', async () => {
  const { r, sent } = await viaForm('ashby', `${ashbyForm()}<!-- UPLOAD-FAILS -->`);
  assert.equal(sent.length, 0);
  assert.match(r.blocked[0].why, /resume upload did not finish.*Not sent/);
});
test('sees required Ashby checkbox groups', async () => {
  const { r, sent } = await viaForm('ashby', ashbyForm('<div data-field-path="m"><fieldset><label class="ashby-application-form-question-title _required_x">Why us? Select all.</label><label><input type=checkbox name="Mission">Mission</label><label><input type=checkbox name="Culture">Culture</label></fieldset></div>'));
  assert.equal(sent.length, 0);
  assert.match(r.snags[0].why, /Why us\? Select all\./);
});
test('stays inside Ashby employers\' application limits', async () => {
  const now = () => Date.parse('2026-12-28T12:00:00Z');
  const job = (id, company, title) => ({ id, kind: 'ashby', board: 'x', company, title, location: 'New York', text: '', url: `u${id}`, ranges: [] });
  const jobs = [job(1, 'Fresh', 'Risk Manager'), job(2, 'Fresh', 'Credit Manager'), job(3, 'Recent', 'Risk Manager'), job(4, 'Full', 'Risk Manager'), job(5, 'Old', 'Risk Manager'), job(6, 'Old', 'Credit Manager')];
  const earlier = [['Recent', 'Other', '2026-12-20'], ['Full', 'A', '2026-10-01'], ['Full', 'B', '2026-11-01'], ['Old', 'Risk Manager', '2026-06-01']].map(([company, title, appliedAt]) => ({ company, title, appliedAt }));
  const r = await run({ cfg: { ...cfg, greenhouseBoards: [], ashbyBoards: { x: 'X' }, ashbyLimits: { perCompany: 2, days: 180, spacingDays: 15, sameRoleDays: 365 }, applyIfSalaryUnlisted: true }, profile, submit: false, dir: '',
    ledger: new Ledger('/nonexistent', now, earlier), asks: Object.fromEntries(jobs.map((j) => [j.url, ['Legal Name']])), sources: { ashby: async () => jobs, salaryOf: async () => [] } });
  assert.deepEqual(r.planned.map((x) => x.job.company).sort(), ['Fresh', 'Old']);
  assert.equal(r.planned.find((x) => x.job.company === 'Old').job.id, 6);
});
test('uses work history for contractor questions and declines marketing', () => {
  const me = { ...profile, pastEmployers: ['Stripe'], maxOfficeDays: 3 };
  const t = (q, company = 'Acme') => answer(q, me, { company, region: 'NY' })?.text;
  for (const q of ['Have you ever worked for our company before?', 'Have you ever provided any contract work for Acme, Inc. or its affiliates?', 'Would you like to receive marketing communications about careers?', 'Can Acme text you updates about your application?']) assert.equal(t(q), 'No', q);
  assert.equal(t('Have you ever worked for our company before?', 'Stripe'), undefined);
  assert.equal(t('I agree to receive text messages from Acme'), undefined);
  assert.equal(t('Hybrid: employees work Tuesdays through Thursdays from our HQ in Manhattan. Are you able to attend the office?'), 'Yes');
});
test('export control, essential functions and outside roles', () => {
  const { choose } = require('../lib/answers');
  const me = { ...profile, usCitizen: true, sanctionedCountryTies: false, canDoEssentialFunctions: true, outsideRoles: 'Board member, Test Foundation' };
  const ask = (q, p = me) => answer(q, p, { company: 'Acme', region: 'NY' });
  const which = 'Please confirm whether any of the below applies to you. This information will only be used to ensure compliance with U.S. sanctions and export controls.';
  assert.equal(choose(['Citizen or permanent resident of Cuba', 'None of the above'], ask(which)), 1);
  assert.equal(ask('Are you a citizen or legal permanent resident of Cuba, Iran, North Korea, Syria or Ukraine (Crimea region)?').text, 'No');
  assert.equal(ask('Do you hold an ADDITIONAL citizenship of any other country that is NOT Iran, Cuba, Syria or North Korea?'), null);
  assert.equal(ask('Can you perform these essential functions of the job with reasonable accommodation?').text, 'Yes');
  assert.equal(ask('Do you have any outside business activity(ies) (advisory, consulting, or board roles) that you would continue?').text, 'Yes');
  assert.equal(ask('Can you perform the essential functions of this job?', profile), null);
});
test('says not a protected veteran, and nothing broader', () => {
  const { choose } = require('../lib/answers');
  const me = { ...profile, protectedVeteran: false, protectedVeteranSpouse: false };
  const pick = (q, options, p = me) => options[choose(options, answer(q, p, { company: 'Acme', region: 'NY' }))];
  const gh = ['I am not a protected veteran', 'I identify as one or more of the classifications of a protected veteran', "I don't wish to answer"];
  assert.equal(pick('Veteran Status', gh), gh[0]);
  assert.equal(pick('Veteran Status', gh, profile), gh[2]);
  assert.equal(pick('Veteran status', ['I am a veteran', 'I am not a veteran', 'Decline to self-identify']), 'Decline to self-identify');
  assert.equal(pick('Are you a protected veteran?', ['Yes', 'No']), 'No');
  assert.equal(pick('Are you the spouse of a protected veteran?', ['Yes', 'No']), 'No');
});
test('answers address, start date and citizenship questions, and leaves broader ones alone', () => {
  const { choose } = require('../lib/answers');
  const me = { ...profile, usCitizen: true, state: 'New York', location: 'New York', street: '1 Test St', zip: '10001', timezone: 'Eastern Time', education: "Bachelor's", startDate: 'After March 1, 2030', restrictiveAgreements: false, governmentOfficial: false, contactEmployer: true };
  const ask = (q, p = me, region = 'NY') => answer(q, p, { company: 'Acme', region });
  const t = (q) => ask(q)?.text;
  assert.deepEqual(['Address Line 1', 'Zip / postal code', "What's your postal code?", 'Home Address Zip Code', 'What is your primary mailing address?', 'When would you be available to start if offered the position?'].map(t),
    ['1 Test St', '10001', '10001', '10001', '1 Test St, New York, NY 10001', 'After March 1, 2030']);
  assert.equal(choose(['MST', 'EST'], ask('What timezone do you live in?')), 1);
  assert.equal(choose(["Associate's", 'Bachelor\u2019s Degree'], ask('What is your highest level of completed education?')), 1);
  assert.equal(choose(['Green Card', 'United States Citizen'], ask('Which work authorization best describes you?')), 1);
  assert.equal(choose(['Yes, I am a relative', 'No, I am not a relative'], ask('Are you a close relative of a government official (i.e., child)?')), 1);
  assert.equal(t('Are you currently bound by any agreements with a current or former employer that may restrict your ability to work for Acme? This includes non-disclosure agreements.'), 'No');
  for (const q of ['Do you have a non-compete, non-disclosure or non-solicitation agreement?', 'Are you subject to any employment agreements and/or post-employment restrictions?', 'Have you ever worked for the local, state, or federal government?', 'Please indicate your notice period in Months', 'United States', 'Address the main risk']) assert.equal(ask(q), null, q);
  assert.equal(ask('Do you currently have legal work authorization in the country where this position is based?', me, 'EU'), null);
  assert.equal(ask('Zip code', profile), null);
});
test('spreads applications across companies', async () => {
  const now = () => Date.parse('2026-12-31T12:00:00Z');
  const job = (id, company, title) => ({ id, board: 'x', company, title, location: 'New York', text: '', url: `u${id}` });
  const jobs = [job(1, 'Busy', 'Credit Manager'), job(2, 'Rested', 'Credit Manager'), job(3, 'New', 'Credit Manager'), job(4, 'New', 'Risk Manager'), job(5, 'Busy Two', 'Credit Manager')];
  const go = (links = [], dailyLimit = 3) => run({ cfg: { ...cfg, dailyLimit, applyIfSalaryUnlisted: true, maxPerCompanyPerRun: 1, companyRestDays: 14 }, profile, submit: false, dir: '', links,
    ledger: new Ledger('/nonexistent', now, [{ company: 'Busy', title: 'Other', appliedAt: '2026-12-20T00:00:00Z' }, { company: 'Rested', title: 'Other', appliedAt: '2026-12-10T00:00:00Z' }]),
    sources: { greenhouse: async () => jobs, salaryOf: async () => [] } });
  assert.deepEqual((await go()).planned.map((x) => x.job.company).sort(), ['Busy Two', 'New', 'Rested']);
  assert.equal((await go([], 7)).planned.map((x) => x.job.company).at(-1), 'Busy'); // only once the others run out
  assert.equal((await go([], 7)).planned.length, 4);
  assert.equal((await go(['https://job-boards.greenhouse.io/x/jobs/1'])).planned.length, 1);
});
test('reports a refused Ashby form as not submitted', async () => {
  const { r } = await viaForm('ashby', ashbyForm().replace('/thanks', '/check'), {}, () => 'Your form needs corrections: Missing entry for Phone');
  assert.match(r.blocked[0].why, /NOT submitted. The site said: Your form needs corrections.*Phone/);
});
test('fills a Lever form after it has read the resume', async () => {
  const { r, sent } = await viaForm('lever', leverForm);
  assert.equal(r.applied.length, 1, JSON.stringify([r.blocked, r.snags, r.errors]));
  assert.deepEqual(['name', 'sel', 'c1'].map((k) => sent[0].get(k)), ['Test Person', 'ny', 'y']);
});
test('takes Ashby and Lever links, whatever the capitals', async () => {
  const id = '704491d3-728f-4592-84f3-3ab9d9d9d9da';
  const job = { id, kind: 'ashby', board: 'coinflow', company: 'Coinflow', title: 'Office Helper', location: 'New York', text: '', url: 'u', ranges: [] };
  const r = await run({ cfg: { ...cfg, ashbyBoards: { coinflow: 'Coinflow' } }, profile, submit: false, dir: '', ledger: new Ledger('/nonexistent'), asks: { u: ['Legal Name', "What is your legal first name?"] },
    links: [`https://jobs.ashbyhq.com/Coinflow/${id}`], sources: { ashby: async (b, n) => (b === 'coinflow' && n === 'Coinflow' ? [job] : []), salaryOf: async () => [] } });
  assert.deepEqual([r.planned.length, r.errors], [1, []]);
});
test('reads Ashby and Lever feeds', async () => {
  const real = global.fetch;
  global.fetch = async (u) => new Response(JSON.stringify(u.includes('ashby')
    ? { jobs: [{ id: 'x', title: 'Risk Lead ', location: 'NYC', secondaryLocations: [{ location: 'London' }], workplaceType: 'Remote', address: { postalAddress: { addressCountry: 'United States' } }, jobUrl: 'j', applyUrl: 'a', descriptionPlain: 'd',
      compensation: { compensationTiers: [{ title: 'NYC', components: [{ compensationType: 'Salary', interval: '1 YEAR', currencyCode: 'USD', minValue: 130000, maxValue: 170000 }, { compensationType: 'EquityCashValue', interval: '1 YEAR', minValue: null }] }] } }, { id: 'y', title: 'Hidden', isListed: false }] }
    : [{ id: 'z', text: 'Ops Lead', categories: { allLocations: ['New York'] }, workplaceType: 'hybrid', salaryRange: { interval: 'per-hour-wage', currency: 'USD', min: 70, max: 80 }, hostedUrl: 'h', applyUrl: 'a' }]));
  try {
    const s = require('../lib/sources');
    const [a, ...rest] = await s.ashby('acme', 'Acme');
    assert.equal(rest.length, 0);
    assert.deepEqual([a.company, a.title, a.location], ['Acme', 'Risk Lead', 'NYC; London, United States (Remote)']);
    assert.deepEqual(await s.salaryOf(a), [{ min: 130000, max: 170000, currency: 'USD', unit: 'year', label: 'NYC' }]);
    assert.equal((await s.lever('acme', 'Acme'))[0].ranges[0].unit, 'hour');
  } finally { global.fetch = real; }
});
test('leads come with their source, minus jobs the bot can apply to itself', async () => {
  const { parseWwr } = require('../lib/sources');
  const [w] = parseWwr('<item><title>Acme: Risk &amp; Fraud Lead: US</title><region>Anywhere in the World</region><description>&lt;p&gt;$150,000 - $160,000&lt;/p&gt;</description><link>https://w/1?a=1&amp;b=2</link></item>');
  assert.deepEqual([w.company, w.title, w.url, w.ranges[0].min], ['Acme', 'Risk & Fraud Lead: US', 'https://w/1?a=1&b=2', 150000]);
  const own = { id: 1, board: 'acme', company: 'Acme', title: 'Credit Manager', location: 'New York', text: '', url: '' };
  const r = await run({ cfg: { ...cfg, applyIfSalaryUnlisted: true }, profile, submit: false, dir: '', ledger: new Ledger('/nonexistent'),
    sources: { greenhouse: async () => [own], salaryOf: async () => [], leadBoards: { Demo: async () => [w, { ...own, ranges: [] }], Down: async () => { throw new Error('HTTP 500'); } } } });
  assert.deepEqual(r.leads.map((l) => l.job.title), ['Risk & Fraud Lead: US']);
  assert.match(message(r).text, /Source: Demo/);
  assert.ok(r.errors.includes('Down: HTTP 500'));
});
test('an earlier application with no known role holds the whole company', () => {
  const l = new Ledger('/nonexistent', () => Date.parse('2026-12-28T12:00:00Z'), [{ company: 'Acme', appliedAt: '2026-12-10T00:00:00Z' }]);
  assert.ok(l.recentlyApplied({ company: 'Acme', title: 'Anything' }, 30));
  assert.ok(!l.recentlyApplied({ company: 'Acme Two', title: 'Anything' }, 30));
});
test('skips student and office manager jobs', () => {
  const { classify } = require('../lib/match');
  for (const title of ['Working Student - Corporate IT & Operations', 'Office Operations Manager - Paris', 'Operations Trainee']) assert.equal(classify({ title }), null, title);
  assert.ok(classify({ title: 'Merchant Risk Operations Manager' }));
});
test('reads pay when the currency is written as letters', () => {
  const read = (t) => salaryFromText(t).map((r) => [r.min, r.max, r.currency]);
  assert.deepEqual(read('Total compensation: 85,000 - 120,000 EUR The total'), [[85000, 120000, 'EUR']]);
  assert.deepEqual(read('Miami base salary range (USD): 110K - 160K Washington base salary range(USD): 110K - 160K'), [[110000, 160000, 'USD'], [110000, 160000, 'USD']]);
  assert.deepEqual(read('base salary range is between 34,083 - 38,750 PLN gross monthly'), []);
  assert.deepEqual(read('We pay 40,000 - 50,000 merchants a day'), []);
});
test('an approved job skips the pay rules', async () => {
  const job = { id: 1, board: 'x', company: 'X', title: 'Risk Manager', location: 'Miami, FL', text: '', url: 'https://x/1' };
  const go = (approvedJobs) => run({ cfg, profile: { ...profile, approvedJobs }, submit: false, dir: '', ledger: new Ledger('/nonexistent'), sources: { greenhouse: async () => [job], salaryOf: async () => [{ min: 110000, max: 160000, currency: 'USD', unit: 'year' }] } });
  assert.equal((await go()).planned.length, 0);
  assert.equal((await go(['https://x/1'])).planned.length, 1);
});
test('a CAPTCHA goes to the report at once and the rest of that form system waits', async () => {
  const captcha = '<script>document.forms[0].onsubmit = (e) => { e.preventDefault(); const f = document.createElement("iframe"); f.title = "recaptcha challenge expires in two minutes"; f.src = "/recaptcha"; document.body.append(f); }</script>';
  const srv = http.createServer((q, s) => {
    s.setHeader('content-type', 'text/html');
    if (q.url.startsWith('/graphql')) return s.end('{}');
    if (q.url.startsWith('/confirmation')) return s.end('Thank you for applying');
    s.end(q.url.startsWith('/a') ? ashbyForm() + captcha : form(''));
  }).listen(0);
  const base = `http://127.0.0.1:${srv.address().port}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jb-'));
  fs.writeFileSync(path.join(dir, 'cv.pdf'), 'x');
  const job = (id, kind, title) => ({ id, kind, board: 'x', company: `Co ${id}`, title, location: 'New York', text: '', url: `${base}/${id}`, applyUrl: `${base}/${id}`, ranges: [] });
  const ledger = new Ledger(path.join(dir, 'l.json'));
  try {
    const r = await run({ cfg: { ...cfg, applyIfSalaryUnlisted: true, ashbyBoards: { x: 'X' } }, profile, ledger, submit: true, dir, humanWaitMs: 600000,
      sources: { greenhouse: async () => [job('g1', 'greenhouse', 'Credit Manager')], ashby: async () => [job('a1', 'ashby', 'Credit Risk Manager'), job('a2', 'ashby', 'Credit Risk Manager')], salaryOf: async () => [] },
      launch: () => require('playwright').chromium.launch() });
    assert.deepEqual(r.blocked.map((b) => b.job.id), ['a1'], JSON.stringify([r.errors, r.snags]));
    assert.match(r.blocked[0].why, /NOT submitted.*CAPTCHA/);
    assert.deepEqual(r.applied.map((b) => b.job.id), ['g1']);
    assert.equal(ledger.countToday(), 1);
  } finally { srv.close(); }
});
test('opens a new browser when the window was closed', async () => {
  const srv = http.createServer((q, s) => { s.setHeader('content-type', 'text/html'); s.end(q.url.startsWith('/confirmation') ? 'Thank you for applying' : form('')); }).listen(0);
  const base = `http://127.0.0.1:${srv.address().port}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jb-'));
  fs.writeFileSync(path.join(dir, 'cv.pdf'), 'x');
  const jobs = [1, 2, 3].map((id) => ({ id, board: 'x', company: `Co ${id}`, title: 'Credit Manager', location: 'New York', text: '', url: `${base}/${id}`, applyUrl: `${base}/${id}` }));
  let last;
  try {
    const r = await run({ cfg: { ...cfg, applyIfSalaryUnlisted: true }, profile, ledger: new Ledger(path.join(dir, 'l.json')), submit: true, dir,
      makeLetter: async (j) => { if (j.id === 2) await last.close(); return path.join(dir, 'cv.pdf'); },
      sources: { greenhouse: async () => jobs, salaryOf: async () => [] }, launch: async () => { last = await require('playwright').chromium.launch(); return last; } });
    assert.equal(r.applied.length, 3, JSON.stringify(r.blocked));
  } finally { srv.close(); }
});
test('respects a company limit on applications', async () => {
  const now = () => Date.parse('2027-01-01T12:00:00Z');
  const earlier = ['A', 'B', 'C'].map((title) => ({ company: 'Robinhood', title, appliedAt: '2026-12-01T00:00:00Z' }));
  const jobs = ['Robinhood', 'Other'].map((company, id) => ({ id, board: 'x', company, title: 'Credit Manager', location: 'New York', text: '', url: `u${id}` }));
  const r = await run({ cfg: { ...cfg, applyIfSalaryUnlisted: true, companyLimits: { robinhood: { max: 3, days: 90 } } }, profile, submit: false, dir: '', ledger: new Ledger('/nonexistent', now, earlier), sources: { greenhouse: async () => jobs, salaryOf: async () => [] } });
  assert.deepEqual(r.planned.map((x) => x.job.company), ['Other']);
});
test('a frozen page is given up on, and the next job still goes out', async () => {
  const freeze = '<script>setTimeout(() => { for (;;); }, 300)</script>';
  const srv = http.createServer((q, s) => {
    s.setHeader('content-type', 'text/html');
    if (q.url.startsWith('/confirmation')) return s.end('Thank you for applying');
    if (q.url.startsWith('/frozen')) return s.end(`Please wait${freeze}`);
    s.end(q.url === '/1' ? form('') + freeze : q.url === '/2' ? form('').replace('/confirmation', '/frozen') : form(''));
  }).listen(0);
  const base = `http://127.0.0.1:${srv.address().port}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jb-'));
  fs.writeFileSync(path.join(dir, 'cv.pdf'), 'x');
  const jobs = [1, 2, 3].map((id) => ({ id, board: 'x', company: `Co ${id}`, title: 'Credit Manager', location: 'New York', text: '', url: `${base}/${id}`, applyUrl: `${base}/${id}` }));
  const ledger = new Ledger(path.join(dir, 'l.json'));
  try {
    const r = await run({ cfg: { ...cfg, applyIfSalaryUnlisted: true, maxFormSeconds: 12 }, profile, ledger, submit: true, dir, humanWaitMs: 600000,
      sources: { greenhouse: async () => jobs, salaryOf: async () => [] }, launch: () => require('playwright').chromium.launch() });
    assert.deepEqual(r.applied.map((x) => x.job.id), [3], JSON.stringify(r.blocked));
    assert.match(r.blocked.find((b) => b.job.id === 1).why, /stopped responding.*Not sent/);
    assert.match(r.blocked.find((b) => b.job.id === 2).why, /froze after/);
    assert.equal(ledger.rows.find((x) => x.company === 'Co 2').status, 'unconfirmed'); // may have been sent, so never retried
  } finally { srv.close(); }
});
test('ignores a lock left by a run that is gone, but not a live one', () => {
  const lock = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'jb-')), 'run.lock');
  fs.writeFileSync(lock, '99999999');
  takeLock(lock);
  assert.equal(fs.readFileSync(lock, 'utf8'), String(process.pid));
  assert.throws(() => takeLock(lock), /EEXIST/);
});
test('education answers come from the profile, and only for education fields', () => {
  const me = { ...profile, school: 'University at Albany', degree: "Bachelor's Degree", major: 'Business Administration', graduationYear: 2011 };
  const pick = (q, o) => o[choose(o, answer(q, me, usJob))];
  assert.equal(pick('School', ['Albany State University', 'University at Albany - SUNY']), 'University at Albany - SUNY');
  assert.equal(pick('Degree', ["Associate's Degree", "Bachelor's Degree"]), "Bachelor's Degree");
  assert.equal(pick('Discipline', ['Business', 'Business Administration']), 'Business Administration');
  assert.equal(answer('Education End date year', me, usJob).text, '2011');
  assert.equal(answer('End date year', me, usJob), null); // could be a job
  assert.equal(answer('School', profile, usJob), null);
});
test('looks through the whole list when typing hides the right Ashby choice', async () => {
  const box = () => `<input role=combobox id=hb oninput="[...hl.children].forEach((o) => { o.hidden = !o.innerText.toLowerCase().includes(hb.value.toLowerCase()); })"><div id=hl>${['Company blog', 'Acme careers page'].map((o) => `<div role=option onclick="hv.value=this.innerText">${o}</div>`).join('')}</div><input type=hidden id=hv name=hear>`;
  const { r, sent } = await viaForm('ashby', ashbyForm(field('h', 'How did you hear about Acme?', box())));
  assert.equal(r.applied.length, 1, JSON.stringify([r.blocked, r.snags, r.errors]));
  assert.equal(sent[0].get('hear'), 'Acme careers page');
});
