// Fills one application form. Submits only when every required question has a known answer.
const fs = require('fs');
const { answer, choose } = require('./answers');

class Snag extends Error {}
class Stuck extends Snag {} // the page froze, so the browser needs replacing
class Wiped extends Snag {} // the page cleared answers we had typed; worth another try

// A frozen page can leave a browser call waiting forever, so nothing waits without a limit.
function within(ms, promise, what = 'the page stopped responding') {
  let timer;
  promise.catch(() => {}); // it may still fail after we stopped waiting
  return Promise.race([promise, new Promise((_, no) => { timer = setTimeout(() => no(new Stuck(what)), ms); })]).finally(() => clearTimeout(timer));
}

const CONTROLS = 'input:not([type=hidden]):not([type=submit]):not([type=button]), textarea, select';

const describe = (el, mark = true) => {
  if (mark) el.setAttribute('data-jobbot', '');
  const byIds = (ids) => (ids || '').split(/\s+/).map((id) => document.getElementById(id)?.innerText || '').join(' ').trim();
  const own = byIds(el.getAttribute('aria-labelledby')) || el.labels?.[0]?.innerText || el.getAttribute('aria-label') || '';
  const set = el.closest('fieldset,[role=group],[role=radiogroup]');
  const group = set ? set.querySelector('legend')?.innerText || byIds(set.getAttribute('aria-labelledby')) : '';
  const grouped = ['radio', 'checkbox'].includes(el.type);
  // Ashby and Lever put the question next to the field instead of in its label.
  const entry = el.closest('[data-field-path], .application-question');
  const heading = entry?.querySelector('.ashby-application-form-question-title, .application-label');
  const title = heading?.innerText || '';
  const yesno = el.type === 'checkbox' && !!entry?.querySelector('.ashby-application-form-input-yesno');
  const consent = grouped && !!entry && /consent$/i.test(el.name);
  const dated = /^(start|end) date (month|year)/i.test(own) && el.closest('[class*=education]') ? 'Education ' : '';
  const label = dated + (consent ? 'Text message consent' : grouped ? title || group || own : el.tagName === 'SELECT' ? title || own : own || title).trim();
  return {
    yesno, path: yesno || (entry && el.type === 'checkbox') ? entry.dataset.fieldPath : undefined,
    type: el.type, tag: el.tagName, name: el.name, id: el.id, own: own.trim(), label,
    combo: el.getAttribute('role') === 'combobox',
    required: el.required || el.getAttribute('aria-required') === 'true' || set?.getAttribute('aria-required') === 'true' || /[*✱]\s*$/.test(label) || (!consent && /_required_/.test(heading?.className || '')),
    value: el.value,
    shown: !!(el.offsetWidth || el.offsetHeight) && !el.closest('[aria-hidden=true]'),
  };
};

const clean = (label) => label.replace(/[*✱]/g, '').replace(/\s+/g, ' ').trim();
const COMBO_ON_PAGE = '[role=option]:visible';

const KINDS = { resume: /resume|\bcv\b/i, cover: /cover/i };

// Employers see a plain file name, not our internal one.
const asUpload = (file, p, kind) => ({ name: `${p.firstName}_${p.lastName}_${kind}.pdf`.replace(/\s+/g, '_'), mimeType: 'application/pdf', buffer: fs.readFileSync(file) });

// Ashby saves the file, then links it to the application. Only the second step means it worked.
const ashbySaved = (page) => page.waitForResponse((r) => /graphql/.test(r.url()) && (r.request().postData() || '').includes('"fileHandle"'), { timeout: 30000 })
  .then(async (r) => r.ok() && !(await r.json()).errors).catch(() => false);

async function attach(page, kind, upload, ashby = false) {
  for (const el of await page.locator('input[type=file]').all()) {
    const f = await el.evaluate(describe, false);
    if (!KINDS[kind].test(`${f.id} ${f.name} ${f.label}`)) continue;
    const saved = ashby && ashbySaved(page);
    await el.setInputFiles(upload);
    if (saved && !await saved) throw new Snag(`the ${kind === 'cover' ? 'cover letter' : 'resume'} upload did not finish`);
    return true;
  }
  return false;
}

const uploadDone = (page, name, kind) => page.waitForFunction(([n, k]) => document.body.innerText.includes(n)
  || [...document.querySelectorAll('input[type=file]')].some((e) => e.files[0]?.name === n)
  || [...document.querySelectorAll('.file-upload')].some((g) => new RegExp(k, 'i').test(g.innerText) && !g.querySelector('[role=progressbar], input[type=file]')),
[name, KINDS[kind].source], { timeout: 20000 }).catch(() => { throw new Snag(`the ${kind === 'cover' ? 'cover letter' : 'resume'} upload did not finish`); });

// Opens a form and lists its required questions, without typing or uploading anything.
async function survey(browser, job) {
  const page = await browser.newPage();
  try {
    await openForm(page, job.applyUrl);
    const asked = new Set();
    for (const el of await page.locator(CONTROLS).all()) {
      const f = await el.evaluate(describe, false);
      const label = clean(f.label);
      if (f.required && (f.shown || f.yesno || f.type === 'file') && !(f.type === 'file' && KINDS.resume.test(`${f.id} ${f.name} ${label}`))) asked.add(label || 'an unlabelled required question');
    }
    return [...asked];
  } finally { await within(5000, page.close()).catch(() => {}); }
}

async function openForm(page, url, reload = false) {
  const go = { waitUntil: 'domcontentloaded', timeout: 45000 };
  const res = reload ? await page.reload(go) : await page.goto(url, go);
  if (res && !res.ok()) throw new Snag(`application page returned HTTP ${res.status()}`);
  await page.locator('input[type=file]').first().waitFor({ state: 'attached', timeout: 20000 })
    .catch(() => { throw new Snag('no application form on the page'); });
  // Text typed before the page finishes loading gets wiped.
  await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});
}

async function fillForm(page, { profile, job, resumePath, letterPath }) {
  // Upload first: the upload redraws part of the form.
  const uploads = [];
  const resume = asUpload(resumePath, profile, 'Resume');
  // Lever reads the resume and may fill in fields from it, so let that finish before typing.
  const parsed = job.kind === 'lever' ? page.waitForResponse((r) => /parseResume/i.test(r.url()), { timeout: 20000 }).catch(() => {}) : null;
  if (!await attach(page, 'resume', resume, job.kind === 'ashby')) throw new Snag('could not find the resume upload');
  uploads.push([resume.name, 'resume']);
  if (parsed) { await parsed; await page.waitForTimeout(1000); }
  if (letterPath) {
    const cover = asUpload(letterPath, profile, 'Cover_Letter');
    if (await attach(page, 'cover', cover, job.kind === 'ashby')) uploads.push([cover.name, 'cover']);
  }

  const missing = [];
  const groupsDone = new Set();
  // Forms add and redraw fields as you answer, so look for the next unvisited one each time.
  for (let guard = 0; guard < 200; guard++) {
    const handle = await page.locator(CONTROLS).and(page.locator(':not([data-jobbot])')).first().elementHandle({ timeout: 300 }).catch(() => null);
    if (!handle) break;
    const el = handle;
    const f = await el.evaluate(describe);
    const label = clean(f.label);
    if (f.type === 'file') {
      if (f.required && !uploads.some(([, k]) => KINDS[k].test(`${f.id} ${f.name} ${label}`))) missing.push(label || 'an extra file upload');
      continue;
    }
    if (!f.shown && !f.yesno) continue;
    const a = answer(label, profile, job);
    let done = false;

    if (f.yesno) {
      const buttons = page.locator(`[data-field-path=${JSON.stringify(f.path)}] .ashby-application-form-input-yesno button`);
      const i = choose(await buttons.allInnerTexts(), a);
      if (i >= 0) { await buttons.nth(i).click(); done = true; }
    } else if (['radio', 'checkbox'].includes(f.type)) {
      const key = f.path || f.name || label;
      if (groupsDone.has(key)) continue;
      groupsDone.add(key);
      const peers = f.path ? await page.locator(`[data-field-path=${JSON.stringify(f.path)}] input[type=checkbox]`).all() : f.name ? await page.locator(`input[name=${JSON.stringify(f.name)}]`).all() : [el];
      const i = choose(await Promise.all(peers.map(async (x) => (await x.evaluate(describe)).own)), a);
      if (i >= 0) { await peers[i].check({ force: true }); done = true; }
    } else if (f.tag === 'SELECT') {
      const i = choose(await el.$$eval('option', (os) => os.map((o) => o.innerText)), a);
      if (i >= 0) { await el.selectOption({ index: i }); done = true; }
    } else if (f.combo) {
      if (a) {
        await el.click();
        const typed = a.search || (job.kind === 'ashby' || /location|city/i.test(label) ? a.text : '');
        if (typed) await el.type(typed, { delay: 30 });
        const options = page.locator(COMBO_ON_PAGE);
        const pick = async () => {
          await options.first().waitFor({ timeout: 5000 }).catch(() => {});
          return choose(await options.allInnerTexts(), a);
        };
        let i = await pick();
        if (i < 0 && typed && job.kind === 'ashby') { // our wording may have filtered out the right choice
          await el.fill('');
          await page.waitForTimeout(500);
          i = await pick();
        }
        if (i >= 0) { await options.nth(i).click(); done = true; } else await el.press('Escape');
      }
    } else if (f.id === 'location-input' && a?.text) { // Lever
      await el.type(a.text, { delay: 30 });
      const place = page.locator('.dropdown-location:visible').first();
      await place.waitFor({ timeout: 5000 }).catch(() => {});
      if (await place.count()) { await place.click(); done = true; }
    } else if (a?.text) {
      await el.fill(f.type === 'number' ? a.number || a.text : a.text);
      done = true;
    }
    if (!done && f.required) missing.push(label || 'an unlabelled required question');
  }
  // Never submit if the page dropped something we typed.
  const wiped = [];
  for (const el of await page.locator(CONTROLS).all()) {
    const f = await el.evaluate(describe);
    if (f.required && f.shown && !f.combo && !f.value && !['radio', 'checkbox', 'file'].includes(f.type)) {
      const label = clean(f.label);
      (answer(label, profile, job)?.text ? wiped : missing).push(label || 'an unlabelled required question');
    }
  }
  if (missing.length) throw new Snag(`needs your answer: ${[...new Set(missing)].join(' | ')}`);
  if (wiped.length) throw new Wiped(`the page kept clearing: ${wiped.join(' | ')}`);
  return uploads;
}

const captchaShown = (page) => page.locator('iframe[src*="hcaptcha"][title*="challenge" i]:not([title*="checkbox" i]):visible, iframe[src*="recaptcha"][title*="challenge" i]:visible').count();

// humanWaitMs: how long to wait for an emailed code. blockerWaitMs: the same for CAPTCHAs and refused forms.
// beforeSubmit runs just before the click, so the ledger knows even if we crash after it.
async function applyTo(browser, opts, beforeSubmit) {
  const page = await within(30000, browser.newPage());
  const prepare = async () => {
    let uploads;
    for (let tries = 1; !uploads; tries++) {
      await openForm(page, opts.job.applyUrl, tries > 1);
      if (tries > 1) await page.waitForTimeout(2000);
      await page.getByRole('button', { name: /^necessary only$/i }).click({ timeout: 500 }).catch(() => {}); // cookie banner
      try { uploads = await fillForm(page, opts); } catch (e) { if (!(e instanceof Wiped) || tries === 3) throw e; }
    }
    if (opts.job.kind === 'ashby') await page.waitForTimeout(1500); // it saves each answer as you go
    else for (const [name, kind] of uploads) await uploadDone(page, name, kind);
    await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});
    const submit = page.getByRole('button', { name: /submit( application)?/i });
    if (await submit.count() !== 1) throw new Snag('could not identify the submit button');
    return submit;
  };
  try {
    const submit = await within(opts.formMs || 240000, prepare());
    beforeSubmit();
    await within(40000, submit.click());
    let frozen = 0;
    let deadline = Date.now() + 20000;
    let human = null;
    while (Date.now() < deadline) {
      if (/confirmation|\/thanks\b/i.test(page.url())) return { status: 'applied' };
      const body = await within(5000, page.locator('body').innerText()).then((t) => { frozen = 0; return t; }, (e) => { if (e instanceof Stuck) frozen++; return ''; });
      if (frozen >= 3) break;
      if (/thank you for (applying|your application)|application (has been |was )?(successfully )?(received|submitted)/i.test(body)) return { status: 'applied' };
      // The site said no, so nothing was sent. Not retried automatically.
      const refused = body.match(/(your form needs corrections|we couldn.t submit your application|there was a problem verifying this submission)[\s\S]{0,200}/i);
      if (refused && !opts.blockerWaitMs) return { status: 'needs-human', captcha: /verifying/i.test(refused[0]), why: `NOT submitted. The site said: ${refused[0].replace(/\s+/g, ' ').trim()}` };
      if (refused && !human) {
        human = 'a correction';
        console.log(`\n>>> ${opts.job.title}, ${opts.job.company}: the site did not accept the form. Fix it in the browser window and submit. Waiting up to 10 minutes.`);
        deadline = Date.now() + opts.blockerWaitMs;
      }
      if (!human) {
        if (await within(5000, captchaShown(page)).catch(() => 0)) human = 'a CAPTCHA';
        else if (/(security|verification) code/i.test(body)) human = 'a code it emailed you';
        const captcha = human === 'a CAPTCHA';
        const wait = captcha ? opts.blockerWaitMs : opts.humanWaitMs;
        if (human && !wait) return { status: 'needs-human', captcha, why: `NOT submitted. The site wants ${human}, which only you can complete.` };
        if (human) {
          console.log(`\n>>> ${opts.job.title}, ${opts.job.company}: the site wants ${human}. Finish it in the browser window and submit. Waiting up to 10 minutes.`);
          deadline = Date.now() + wait;
        }
      }
      await page.waitForTimeout(500).catch(() => {});
      if (page.isClosed()) break;
    }
    if (frozen) return { status: 'unconfirmed', stuck: true, why: 'the page froze after the bot pressed submit; check your email before retrying' };
    if (human) return { status: 'unconfirmed', why: `the site wanted ${human}, and I did not see it finish; check your email before retrying` };
    return { status: 'unconfirmed', why: 'no confirmation page appeared; check your email before retrying' };
  } finally {
    if (opts.shotPath) await within(15000, page.screenshot({ path: opts.shotPath, fullPage: true })).catch(() => {});
    await within(5000, page.close()).catch(() => {});
  }
}
module.exports = { applyTo, survey, within, Snag, Stuck };
