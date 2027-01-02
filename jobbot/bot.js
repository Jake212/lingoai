#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const { classify, region, salaryCheck, needsMove } = require('./lib/match');
const { Ledger, keyOf } = require('./lib/ledger');
const { answer, officeDays } = require('./lib/answers');
const { applyTo, survey, within, Snag, Stuck } = require('./lib/apply');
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
  if (m) return { kind: 'greenhouse', board: m[1], id: Number(m[2]) };
  const other = l.match(/jobs\.(ashbyhq\.com|lever\.co)\/([^/?#]+)\/([0-9a-f-]{36})/i);
  if (!other) throw new Error(`Not a Greenhouse, Ashby or Lever job link: ${l}`);
  return { kind: /ashby/i.test(other[1]) ? 'ashby' : 'lever', board: decodeURIComponent(other[2]).toLowerCase(), id: other[3] };
}

// Every company page to read. Ashby and Lever don't say the company's name, so config does.
function companyPages(cfg) {
  const named = (kind, list) => Object.entries(list || {}).map(([board, name]) => ({ kind, board, name }));
  return [...cfg.greenhouseBoards.map((board) => ({ kind: 'greenhouse', board })), ...named('ashby', cfg.ashbyBoards), ...named('lever', cfg.leverBoards)];
}
const withName = (cfg, c) => ({ ...c, name: (c.kind === 'ashby' ? cfg.ashbyBoards : cfg.leverBoards)?.[c.board] });

async function logApplied(links, ledger, sources, cfg = {}) {
  for (const c of links.map((l) => withName(cfg, parseLink(l)))) {
    const job = (await sources[c.kind](c.board, c.name)).find((j) => j.id === c.id);
    if (!job) { console.log(`Not logged: ${c.board} job ${c.id} is no longer listed`); continue; }
    ledger.logManual(job);
    console.log(`Logged as applied: ${job.title}, ${job.company}`);
  }
}

async function run({ cfg, profile, ledger, sources, submit, dir, launch, makeLetter, links = [], humanWaitMs = 0, asks = {}, log = () => {} }) {
  const started = Date.now();
  const out = { submit, limit: cfg.dailyLimit, applied: [], blocked: [], planned: [], snags: [], unlisted: [], leads: [], skipped: [], errors: [] };
  // Links you give are your choice, so they skip the role, salary and per-company filters.
  const chosen = links.map(parseLink);
  const same = (a, b) => a.board === b.board && (a.kind || 'greenhouse') === (b.kind || 'greenhouse');
  const pages = chosen.length ? chosen.filter((c, i) => chosen.findIndex((d) => same(c, d)) === i).map((c) => withName(cfg, c)) : companyPages(cfg);
  const boards = await pool(pages, (c) => sources[c.kind](c.board, c.name), 6);
  let jobs = boards.flatMap((r, i) => {
    if (r.status === 'fulfilled') return r.value;
    out.errors.push(`${pages[i].name || pages[i].board}: ${r.reason.cause?.message || r.reason.message}`);
    return [];
  });
  if (chosen.length) {
    for (const c of chosen) if (!jobs.some((j) => same(j, c) && j.id === c.id)) out.errors.push(`${c.board} job ${c.id} is no longer listed`);
    jobs = jobs.filter((j) => chosen.some((c) => same(j, c) && c.id === j.id));
  }
  if (sources.leadBoards && !chosen.length) {
    const direct = new Set(jobs.map(keyOf)); // the bot already applies to these at the source
    await Promise.all(Object.entries(sources.leadBoards).map(async ([source, find]) => {
      try {
        const found = await find((title) => classify({ title }));
        const good = found.filter((j) => classify(j) && region(j.location) && !cfg.excludeCompanies.includes(j.company.toLowerCase()) && !direct.has(keyOf(j))
          && !ledger.recentlyApplied(j, cfg.reapplyAfterDays) && salaryCheck(j.ranges, cfg, j.location).ok
          && (j.ranges.length || !needsMove(j.location))); // not worth a look if it means moving for unknown pay
        for (const j of good) direct.add(keyOf(j));
        out.leads.push(...good.sort((a, b) => classify(b).score - classify(a).score).slice(0, cfg.maxLeadsPerSource || 10)
          .map((job) => ({ job, source, resume: pickResume(profile, classify(job).resume).name, why: job.ranges.length ? '' : 'salary not listed' })));
      } catch (e) { out.errors.push(`${source}: ${e.message}`); }
    }));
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
    // Many Ashby employers limit how often you may apply; these are the strictest limits seen.
    const lim = !chosen.length && job.kind === 'ashby' && cfg.ashbyLimits;
    if (lim && (ledger.recentlyApplied(job, lim.sameRoleDays) || ledger.countCompany(job, lim.spacingDays) || ledger.countCompany(job, lim.days) >= lim.perCompany)) continue;
    const own = !chosen.length && cfg.companyLimits?.[job.company.toLowerCase()];
    if (own && ledger.countCompany(job, own.days) >= own.max) continue;
    seen.add(keyOf(job));
    // Spread applications out: companies you applied to lately are tried only when the others run out.
    const recent = !chosen.length && cfg.companyRestDays ? ledger.countCompany(job, cfg.companyRestDays) : 0;
    fits.push({ job, ...c, recent });
  }
  fits.sort((a, b) => a.recent - b.recent || b.score - a.score);
  const fresh = fits.filter((f) => !f.recent);
  const rested = fits.filter((f) => f.recent);
  const queue = [...fresh];
  log(`Found ${fits.length} jobs that fit. Checking them one at a time.`);

  const addLetter = async (entry, family) => {
    if (!makeLetter) return;
    try { entry.letter = await within(60000, makeLetter(entry.job, family), 'took too long'); } catch (e) { out.errors.push(`Cover letter for ${entry.job.title}: ${e.message}`); }
  };
  const perCompany = {};
  const waiting = []; // never opened, so they don't use up any limit
  const paused = new Set(); // form systems that showed a CAPTCHA in this run
  let browser;
  const openBrowser = async () => { // a closed window must not end the whole run
    if (!browser || browser.isConnected?.() === false) browser = await launch();
    return browser;
  };
  const dropBrowser = async () => {
    const old = browser;
    browser = null;
    if (old) await within(10000, old.close()).catch(() => {});
  };
  let opened = 0;
  try {
    for (let i = 0; i < queue.length || rested.length; i++) {
      if (i === queue.length) queue.push(...rested.splice(0));
      const f = queue[i];
      const used = submit ? ledger.countToday() : out.planned.length;
      if (used >= cfg.dailyLimit || out.blocked.length >= cfg.maxBlockedPerRun) break;
      if (Date.now() - started > (cfg.maxRunMinutes || 90) * 60000) { out.errors.push('Stopped early: the run reached its time limit'); break; }
      if (!chosen.length && (perCompany[f.job.company] || 0) >= (f.job.kind === 'ashby' && cfg.ashbyLimits ? 1 : cfg.maxPerCompanyPerRun)) continue;
      if (paused.has(f.job.kind)) continue;
      let pay;
      try { pay = salaryCheck(await sources.salaryOf(f.job), cfg, f.job.location); } catch (e) { out.errors.push(`${f.job.title}: ${e.message}`); continue; }
      if ((profile.approvedJobs || []).includes(f.job.url)) pay = { ok: true, top: pay.top }; // you said yes to this one despite its pay
      if (pay.unlisted && !f.last && !chosen.length) { queue.push({ ...f, last: true }); continue; } // jobs with known pay go first
      if (!pay.ok && !chosen.length) { if (/not listed|exchange/.test(pay.why)) out.unlisted.push({ job: f.job, why: pay.why }); continue; }
      f.job.payTop = pay.top;
      f.job.remote = f.job.region === 'US' && /remote/i.test(f.job.location);
      const cv = pickResume(profile, f.resume);
      const entry = { job: f.job, resume: cv.name, why: [pay.unlisted && 'salary not listed', cv.why].filter(Boolean).join('; ') };
      let open = [];
      let days = 0;
      const viaForm = ['ashby', 'lever'].includes(f.job.kind);
      if (viaForm && !asks[f.job.url]) {
        // These sites only show their questions on the form itself. Remember them, so each form is opened once.
        if (opened >= (cfg.maxFormsReadPerRun || 30)) continue;
        opened++;
        try {
          log(`Reading the questions: ${f.job.title}, ${f.job.company}`);
          asks[f.job.url] = await within(120000, survey(await openBrowser(), f.job));
        } catch (e) {
          if (e instanceof Stuck) await dropBrowser();
          out.errors.push(`${f.job.title}, ${f.job.company}: ${e.message.split('\n')[0]}`); continue; }
      }
      try {
        const asked = (viaForm ? asks[f.job.url] : await sources.requiredQuestions?.(f.job)) || [];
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
      log(`Applying: ${f.job.title}, ${f.job.company}`);
      try {
        const r = await applyTo(await openBrowser(), { profile, job: f.job, resumePath: path.resolve(dir, cv.file), letterPath: entry.letter, humanWaitMs, blockerWaitMs: chosen.length ? humanWaitMs : 0, formMs: cfg.maxFormSeconds && cfg.maxFormSeconds * 1000, shotPath: path.join(dir, `result-${f.job.id}.png`) }, () => { row = ledger.start(f.job, cv.name); });
        ledger.finish(row, r.status);
        log(`  ${r.status === 'applied' ? 'Applied' : 'Not finished. It will be in your email'}`);
        if (r.stuck) await dropBrowser();
        if (r.captcha && viaForm && !chosen.length) { paused.add(f.job.kind); r.why += ' The bot left other jobs on the same form system for another day.'; }
        (r.status === 'applied' ? out.applied : out.blocked).push({ ...entry, why: r.why || entry.why });
      } catch (e) {
        if (row) ledger.finish(row, 'unconfirmed');
        else perCompany[f.job.company]--;
        log(`  Not finished: ${e.message.split('\n')[0]}`);
        if (e instanceof Stuck) await dropBrowser();
        out.blocked.push({ ...entry, why: `${e instanceof Snag ? e.message : `unexpected error: ${e.message.split('\n')[0]}`}${row ? '' : '. Not sent. The bot will try again next run, so if you apply yourself, log it first.'}` });
      }
    }
  } finally { await dropBrowser(); }
  // Closest to ready first.
  const listed = {};
  const shown = waiting.sort((a, b) => a.open - b.open)
    .filter((w) => (listed[w.job.company] = (listed[w.job.company] || 0) + 1) <= (cfg.maxSnagsPerCompany || Infinity)).slice(0, cfg.maxSnagsPerRun);
  for (const w of shown) await addLetter(w, w.family);
  out.snags.push(...shown);
  const live = new Set(jobs.map((j) => j.url));
  if (!chosen.length && !out.errors.length) for (const u of Object.keys(asks)) if (!live.has(u)) delete asks[u];
  return out;
}

// Two runs at once could exceed the limit. A lock left by a run that no longer exists is ignored.
function takeLock(lock) {
  try { fs.writeFileSync(lock, String(process.pid), { flag: 'wx' }); } catch (e) {
    const pid = e.code === 'EEXIST' && Number(fs.readFileSync(lock, 'utf8'));
    if (!pid) throw e;
    try { process.kill(pid, 0); } catch (gone) { if (gone.code === 'ESRCH') { fs.writeFileSync(lock, String(process.pid)); return; } }
    throw e;
  }
}

async function main() {
  const dir = path.join(__dirname, 'private');
  try { process.loadEnvFile(path.join(dir, '.env')); } catch { /* email settings are optional */ }
  const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
  const lock = path.join(dir, 'run.lock');
  takeLock(lock);
  // Last resort: a stuck run must never block tomorrow's.
  const hours = 3;
  setTimeout(async () => {
    fs.rmSync(lock, { force: true });
    await within(60000, email({ subject: 'Job bot: run stopped', text: `The run was stuck, so it was stopped after ${hours} hours. Anything already sent is in private/ledger.json. The next run starts as usual.` })).catch(() => {});
    process.exit(1);
  }, hours * 3600000).unref();
  try {
    if (process.argv.includes('--applied')) {
      await logApplied(process.argv.filter((a) => a.startsWith('https://')), new Ledger(path.join(dir, 'ledger.json')), require('./lib/sources'), read(path.join(__dirname, 'config.json')));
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
    const asksFile = path.join(dir, 'questions.json');
    const asks = fs.existsSync(asksFile) ? read(asksFile) : {};
    const out = await run({
      cfg: read(path.join(__dirname, 'config.json')), profile: read(path.join(dir, 'profile.json')),
      ledger: new Ledger(path.join(dir, 'ledger.json'), Date.now, earlier), sources: require('./lib/sources'), submit, dir, makeLetter, asks, log: (s) => console.log(`${new Date().toLocaleTimeString('en-US')}  ${s}`), humanWaitMs: process.argv.includes('--show') ? 600000 : 0, links: process.argv.filter((a) => a.startsWith('https://')),
      launch: () => chromium.launch({ headless: !process.argv.includes('--show') }),
    });
    fs.writeFileSync(asksFile, JSON.stringify(asks, null, 2));
    if (printer) await within(10000, printer.close()).catch(() => {});
    const msg = message(out);
    const { text } = msg;
    fs.writeFileSync(path.join(dir, `report-${new Date().toLocaleDateString('en-CA')}-${Date.now()}.txt`), text);
    console.log(text);
    const sent = await email(msg);
    if (!sent) console.log('No email sent: JOBBOT_SMTP_USER and JOBBOT_SMTP_PASS are not set.');
  } finally { fs.rmSync(lock, { force: true }); }
}

module.exports = { run, logApplied, takeLock };
if (require.main === module) {
  main().then(() => process.exit(0), async (e) => {
    const text = `The run stopped early. Anything already sent is in private/ledger.json.\n\n${e.message}`;
    if (e.code !== 'EEXIST') await email({ subject: 'Job bot: run failed', text }).catch(() => {});
    console.error(e.code === 'EEXIST' ? 'Another run is active (or crashed). If none is running, delete private/run.lock.' : e);
    process.exit(1);
  });
}
