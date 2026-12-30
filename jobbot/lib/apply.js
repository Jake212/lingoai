// Fills one application form. Submits only when every required question has a known answer.
const fs = require('fs');
const { answer, choose } = require('./answers');

class Snag extends Error {}
class Wiped extends Snag {} // the page cleared answers we had typed; worth another try

const CONTROLS = 'input:not([type=hidden]):not([type=submit]):not([type=button]), textarea, select';

const describe = (el, mark = true) => {
  if (mark) el.setAttribute('data-jobbot', '');
  const byIds = (ids) => (ids || '').split(/\s+/).map((id) => document.getElementById(id)?.innerText || '').join(' ').trim();
  const own = byIds(el.getAttribute('aria-labelledby')) || el.labels?.[0]?.innerText || el.getAttribute('aria-label') || '';
  const set = el.closest('fieldset,[role=group],[role=radiogroup]');
  const group = set ? set.querySelector('legend')?.innerText || byIds(set.getAttribute('aria-labelledby')) : '';
  const grouped = ['radio', 'checkbox'].includes(el.type);
  const label = (grouped ? group || own : own).trim();
  return {
    type: el.type, tag: el.tagName, name: el.name, id: el.id, own: own.trim(), label,
    combo: el.getAttribute('role') === 'combobox',
    required: el.required || el.getAttribute('aria-required') === 'true' || set?.getAttribute('aria-required') === 'true' || /\*\s*$/.test(label),
    value: el.value,
    shown: !!(el.offsetWidth || el.offsetHeight) && !el.closest('[aria-hidden=true]'),
  };
};

const KINDS = { resume: /resume|\bcv\b/i, cover: /cover/i };

// Employers see a plain file name, not our internal one.
const asUpload = (file, p, kind) => ({ name: `${p.firstName}_${p.lastName}_${kind}.pdf`.replace(/\s+/g, '_'), mimeType: 'application/pdf', buffer: fs.readFileSync(file) });

async function attach(page, kind, upload) {
  for (const el of await page.locator('input[type=file]').all()) {
    const f = await el.evaluate(describe, false);
    if (!KINDS[kind].test(`${f.id} ${f.name} ${f.label}`)) continue;
    await el.setInputFiles(upload);
    return true;
  }
  return false;
}

const uploadDone = (page, name, kind) => page.waitForFunction(([n, k]) => document.body.innerText.includes(n)
  || [...document.querySelectorAll('input[type=file]')].some((e) => e.files[0]?.name === n)
  || [...document.querySelectorAll('.file-upload')].some((g) => new RegExp(k, 'i').test(g.innerText) && !g.querySelector('[role=progressbar], input[type=file]')),
[name, KINDS[kind].source], { timeout: 20000 }).catch(() => { throw new Snag(`the ${kind === 'cover' ? 'cover letter' : 'resume'} upload did not finish`); });

async function fillForm(page, { profile, job, resumePath, letterPath }) {
  // Upload first: the upload redraws part of the form.
  const uploads = [];
  const resume = asUpload(resumePath, profile, 'Resume');
  if (!await attach(page, 'resume', resume)) throw new Snag('could not find the resume upload');
  uploads.push([resume.name, 'resume']);
  if (letterPath) {
    const cover = asUpload(letterPath, profile, 'Cover_Letter');
    if (await attach(page, 'cover', cover)) uploads.push([cover.name, 'cover']);
  }

  const missing = [];
  const groupsDone = new Set();
  // Forms add and redraw fields as you answer, so look for the next unvisited one each time.
  for (let guard = 0; guard < 200; guard++) {
    const handle = await page.locator(CONTROLS).and(page.locator(':not([data-jobbot])')).first().elementHandle({ timeout: 300 }).catch(() => null);
    if (!handle) break;
    const el = handle;
    const f = await el.evaluate(describe);
    const label = f.label.replace(/\*/g, '').replace(/\s+/g, ' ').trim();
    if (f.type === 'file') {
      if (f.required && !uploads.some(([, k]) => KINDS[k].test(`${f.id} ${f.name} ${label}`))) missing.push(label || 'an extra file upload');
      continue;
    }
    if (!f.shown) continue;
    const a = answer(label, profile, job);
    let done = false;

    if (['radio', 'checkbox'].includes(f.type)) {
      const key = f.name || label;
      if (groupsDone.has(key)) continue;
      groupsDone.add(key);
      const peers = f.name ? await page.locator(`input[name=${JSON.stringify(f.name)}]`).all() : [el];
      const i = choose(await Promise.all(peers.map(async (x) => (await x.evaluate(describe)).own)), a);
      if (i >= 0) { await peers[i].check({ force: true }); done = true; }
    } else if (f.tag === 'SELECT') {
      const i = choose(await el.$$eval('option', (os) => os.map((o) => o.innerText)), a);
      if (i >= 0) { await el.selectOption({ index: i }); done = true; }
    } else if (f.combo) {
      if (a) {
        await el.click();
        if (/location|city/i.test(label)) await el.type(a.text || '', { delay: 30 });
        const options = page.locator('[role=option]:visible');
        await options.first().waitFor({ timeout: 5000 }).catch(() => {});
        const i = choose(await options.allInnerTexts(), a);
        if (i >= 0) { await options.nth(i).click(); done = true; } else await el.press('Escape');
      }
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
      const label = f.label.replace(/\*/g, '').replace(/\s+/g, ' ').trim();
      (answer(label, profile, job)?.text ? wiped : missing).push(label || 'an unlabelled required question');
    }
  }
  if (missing.length) throw new Snag(`needs your answer: ${[...new Set(missing)].join(' | ')}`);
  if (wiped.length) throw new Wiped(`the page kept clearing: ${wiped.join(' | ')}`);
  return uploads;
}

const captchaShown = (page) => page.locator('iframe[src*="hcaptcha"][title*="challenge" i]:visible, iframe[src*="recaptcha"][title*="challenge" i]:visible').count();

// beforeSubmit runs just before the click, so the ledger knows even if we crash after it.
async function applyTo(browser, opts, beforeSubmit) {
  const page = await browser.newPage();
  try {
    let uploads;
    for (let tries = 1; !uploads; tries++) {
      const go = { waitUntil: 'domcontentloaded', timeout: 45000 };
      const res = tries === 1 ? await page.goto(opts.job.applyUrl, go) : await page.reload(go);
      if (res && !res.ok()) throw new Snag(`application page returned HTTP ${res.status()}`);
      await page.locator('input[type=file]').first().waitFor({ state: 'attached', timeout: 20000 })
        .catch(() => { throw new Snag('no application form on the page'); });
      // Text typed before the page finishes loading gets wiped.
      await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});
      if (tries > 1) await page.waitForTimeout(2000);
      try { uploads = await fillForm(page, opts); } catch (e) { if (!(e instanceof Wiped) || tries === 3) throw e; }
    }
    for (const [name, kind] of uploads) await uploadDone(page, name, kind);
    await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});
    const submit = page.getByRole('button', { name: /submit( application)?/i });
    if (await submit.count() !== 1) throw new Snag('could not identify the submit button');
    beforeSubmit();
    await submit.click();
    let deadline = Date.now() + 20000;
    let human = null;
    while (Date.now() < deadline) {
      if (/confirmation/i.test(page.url())) return { status: 'applied' };
      const body = await page.locator('body').innerText().catch(() => '');
      if (/thank you for (applying|your application)|application (has been |was )?(received|submitted)/i.test(body)) return { status: 'applied' };
      if (!human) {
        if (await captchaShown(page)) human = 'a CAPTCHA';
        else if (/(security|verification) code/i.test(body)) human = 'a code it emailed you';
        if (human && !opts.humanWaitMs) return { status: 'needs-human', why: `NOT submitted. The site wants ${human}, which only you can complete.` };
        if (human) {
          console.log(`\n>>> ${opts.job.title}, ${opts.job.company}: the site wants ${human}. Finish it in the browser window and submit. Waiting up to 10 minutes.`);
          deadline = Date.now() + opts.humanWaitMs;
        }
      }
      await page.waitForTimeout(500).catch(() => {});
      if (page.isClosed()) break;
    }
    if (human) return { status: 'unconfirmed', why: `the site wanted ${human}, and I did not see it finish; check your email before retrying` };
    return { status: 'unconfirmed', why: 'no confirmation page appeared; check your email before retrying' };
  } finally {
    if (opts.shotPath) await page.screenshot({ path: opts.shotPath, fullPage: true }).catch(() => {});
    await page.close().catch(() => {});
  }
}
module.exports = { applyTo, Snag };
