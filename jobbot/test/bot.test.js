const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { classify, region, salaryFromText, salaryCheck } = require('../lib/match');
const { answer } = require('../lib/answers');
const { Ledger } = require('../lib/ledger');
const { message } = require('../lib/report');
const { run, logApplied } = require('../bot');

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
