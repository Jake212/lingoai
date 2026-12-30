#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const { classify, region, salaryCheck } = require('./lib/match');
const { Ledger, keyOf } = require('./lib/ledger');
const { answer, officeDays } = require('./lib/answers');
const { applyTo, Snag } = require('./lib/apply');
const { pool } = require('./lib/sources');
const { writeLetter } = require('./lib/letter');
const { message, email } = require('./lib/report');

function pickResume(profile, wanted) {
  const r = profile.resumes[wanted];
  if (!r.hold) return { name: wanted, file: r.file };
  return { name: r.fallback, file: profile.resumes[r.fallback].file, why: `${wanted} resume on hold: ${r.hold}` };
}

function parseLink(l) {
  const m = l.match(/greenhouse\.io\/([\w-]+)\/jobs\/(\d+)/);
  if (!m) throw new Error(`Not a Greenhouse job link: ${l}`);
  return { board: m[1], id: Number(m[2]) };
}

async function logApplied(links, ledger, sources) {
  for (const c of links.map(parseLink)) {
    const job = (await sources.greenhouse(c.board)).find((j) => j.id === c.id);
    if (!job) { console.log(`Not logged: ${c.board} job ${c.id} is no longer listed`); continue; }
    ledger.logManual(job);
    console.log(`Logged as applied: ${job.title}, ${job.company}`);
  }
}

async function run({ cfg, profile, ledger, sources, submit, dir, launch, makeLetter, links = [], humanWaitMs = 0 }) {
  const out = { submit, limit: cfg.dailyLimit, applied: [], blocked: [], planned: [], snags: [], unlisted: [], leads: [], skipped: [], errors: [] };
  // Links you give are your choice, so they skip the role, salary and per-company filters.
  const chosen = links.map(parseLink);
  const names = chosen.length ? [...new Set(chosen.map((c) => c.board))] : cfg.greenhouseBoards;
  const boards = await pool(names, (b) => sources.greenhouse(b));
  let jobs = boards.flatMap((r, i) => {
    if (r.status === 'fulfilled') return r.value;
    out.errors.push(`${names[i]}: ${r.reason.cause?.message || r.reason.message}`);
    return [];
  });
  if (chosen.length) {
    for (const c of chosen) if (!jobs.some((j) => j.board === c.board && j.id === c.id)) out.errors.push(`${c.board} job ${c.id} is no longer listed`);
    jobs = jobs.filter((j) => chosen.some((c) => c.board === j.board && c.id === j.id));
  }
  if (sources.builtin && !chosen.length) {
    try {
      const found = await sources.builtin((title) => classify({ title }));
      out.leads = found.filter((j) => classify(j) && region(j.location) && !cfg.excludeCompanies.includes(j.company.toLowerCase()) && salaryCheck(j.ranges, cfg, j.location).ok)
        .map((job) => ({ job, resume: pickResume(profile, classify(job).resume).name }));
    } catch (e) { out.errors.push(`Built In NYC: ${e.message}`); }
  }
  const seen = new Set();
  const fits = [];
  for (const job of jobs) {
    job.region = region(job.location);
    const c = classify(job) || (chosen.length ? { resume: 'operations', score: 0 } : null);
    if (!c || !job.region || cfg.excludeCompanies.includes(job.company.toLowerCase()) || seen.has(keyOf(job))) continue;
    if (ledger.recentlyApplied(job, cfg.reapplyAfterDays, chosen.length > 0)) {
      if (chosen.length) out.errors.push(`${job.title}, ${job.company}: already applied within ${cfg.reapplyAfterDays} days`);
      continue;
    }
    seen.add(keyOf(job));
    fits.push({ job, ...c });
  }
  fits.sort((a, b) => b.score - a.score);

  const addLetter = async (entry, family) => {
    if (!makeLetter) return;
    try { entry.letter = await makeLetter(entry.job, family); } catch (e) { out.errors.push(`Cover letter for ${entry.job.title}: ${e.message}`); }
  };
  const perCompany = {};
  const waiting = []; // never opened, so they don't use up any limit
  let browser;
  try {
    for (const f of fits) {
      const used = submit ? ledger.countToday() : out.planned.length;
      if (used >= cfg.dailyLimit || out.blocked.length >= cfg.maxBlockedPerRun) break;
      if (!chosen.length && (perCompany[f.job.company] || 0) >= cfg.maxPerCompanyPerRun) continue;
      let pay;
      try { pay = salaryCheck(await sources.salaryOf(f.job), cfg, f.job.location); } catch (e) { out.errors.push(`${f.job.title}: ${e.message}`); continue; }
      if (pay.unlisted && !f.last && !chosen.length) { fits.push({ ...f, last: true }); continue; } // jobs with known pay go first
      if (!pay.ok && !chosen.length) { if (/not listed|exchange/.test(pay.why)) out.unlisted.push({ job: f.job, why: pay.why }); continue; }
      f.job.payTop = pay.top;
      f.job.remote = f.job.region === 'US' && /remote/i.test(f.job.location);
      const cv = pickResume(profile, f.resume);
      const entry = { job: f.job, resume: cv.name, why: [pay.unlisted && 'salary not listed', cv.why].filter(Boolean).join('; ') };
      let open = [];
      let days = 0;
      try {
        const asked = await sources.requiredQuestions?.(f.job) || [];
        open = asked.filter((q) => !answer(q, profile, f.job));
        days = Math.max(0, ...asked.map(officeDays));
      } catch { /* the form itself is checked again before submitting */ }
      if (profile.maxOfficeDays && days > profile.maxOfficeDays && !chosen.length) {
        out.skipped.push({ ...entry, why: `wants ${days} office days a week` });
        continue;
      }
      if (open.length) { waiting.push({ ...entry, family: f.resume, open: open.length, why: `needs your answer: ${open.join(' | ')}` }); continue; }
      perCompany[f.job.company] = (perCompany[f.job.company] || 0) + 1;
      await addLetter(entry, f.resume);
      if (!submit) { out.planned.push(entry); continue; }
      let row;
      try {
        browser ??= await launch();
        const r = await applyTo(browser, { profile, job: f.job, resumePath: path.resolve(dir, cv.file), letterPath: entry.letter, humanWaitMs, shotPath: path.join(dir, `result-${f.job.id}.png`) }, () => { row = ledger.start(f.job, cv.name); });
        ledger.finish(row, r.status);
        (r.status === 'applied' ? out.applied : out.blocked).push({ ...entry, why: r.why || entry.why });
      } catch (e) {
        if (row) ledger.finish(row, 'unconfirmed');
        else perCompany[f.job.company]--;
        out.blocked.push({ ...entry, why: `${e instanceof Snag ? e.message : `unexpected error: ${e.message.split('\n')[0]}`}${row ? '' : '. Not sent. The bot will try again next run, so if you apply yourself, log it first.'}` });
      }
    }
  } finally { await browser?.close(); }
  // Closest to ready first.
  const shown = waiting.sort((a, b) => a.open - b.open).slice(0, cfg.maxSnagsPerRun);
  for (const w of shown) await addLetter(w, w.family);
  out.snags.push(...shown);
  return out;
}

async function main() {
  const dir = path.join(__dirname, 'private');
  try { process.loadEnvFile(path.join(dir, '.env')); } catch { /* email settings are optional */ }
  const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
  const lock = path.join(dir, 'run.lock');
  fs.closeSync(fs.openSync(lock, 'wx')); // two runs at once could exceed the limit
  try {
    if (process.argv.includes('--applied')) {
      await logApplied(process.argv.filter((a) => a.startsWith('https://')), new Ledger(path.join(dir, 'ledger.json')), require('./lib/sources'));
      return;
    }
    const { chromium } = require('playwright');
    const letters = path.join(dir, 'letter.json');
    let printer;
    const makeLetter = fs.existsSync(letters) && (async (job, family) => {
      printer ??= await chromium.launch(); // PDFs need a hidden browser, even with --show
      return writeLetter(printer, { job, family, content: read(letters), profile: read(path.join(dir, 'profile.json')), dir: path.join(dir, 'letters') });
    });
    const earlierFile = path.join(dir, 'applied-earlier.json');
    const earlier = fs.existsSync(earlierFile) ? read(earlierFile) : [];
    const submit = process.argv.includes('--submit');
    const out = await run({
      cfg: read(path.join(__dirname, 'config.json')), profile: read(path.join(dir, 'profile.json')),
      ledger: new Ledger(path.join(dir, 'ledger.json'), Date.now, earlier), sources: require('./lib/sources'), submit, dir, makeLetter, humanWaitMs: process.argv.includes('--show') ? 600000 : 0, links: process.argv.filter((a) => a.startsWith('https://')),
      launch: () => chromium.launch({ headless: !process.argv.includes('--show') }),
    });
    await printer?.close();
    const msg = message(out);
    const { text } = msg;
    fs.writeFileSync(path.join(dir, `report-${new Date().toLocaleDateString('en-CA')}-${Date.now()}.txt`), text);
    console.log(text);
    const sent = await email(msg);
    if (!sent) console.log('No email sent: JOBBOT_SMTP_USER and JOBBOT_SMTP_PASS are not set.');
  } finally { fs.unlinkSync(lock); }
}

module.exports = { run, logApplied };
if (require.main === module) {
  main().catch(async (e) => {
    const text = `The run stopped early. Anything already sent is in private/ledger.json.\n\n${e.message}`;
    if (e.code !== 'EEXIST') await email({ subject: 'Job bot: run failed', text }).catch(() => {});
    console.error(e.code === 'EEXIST' ? 'Another run is active (or crashed). If none is running, delete private/run.lock.' : e);
    process.exit(1);
  });
}
