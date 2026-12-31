// Remembers every submission, so the daily limit and the 30-day rule survive restarts.
const fs = require('fs');
const DAY = 86400000;
const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const keyOf = (job) => `${norm(job.company)}|${norm(job.title || '')}`;
const localDay = (t) => new Date(t).toLocaleDateString('en-CA');

class Ledger {
  // earlier: applications you made before using the bot, as { company, title, appliedAt }.
  // Leave out the title if you don't know the role: the whole company then waits.
  constructor(file, now = Date.now, earlier = []) {
    this.file = file;
    this.now = now;
    this.earlier = earlier.map((e) => ({ key: keyOf(e), at: Date.parse(e.appliedAt), status: 'manual' }));
    this.rows = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
  }
  // "submitting" and "unconfirmed" count too: a crash must never cause a double application.
  // A job that stopped at a human check was not sent, so you may retry it by link.
  recentlyApplied(job, days, byLink = false) {
    const whole = keyOf({ company: job.company });
    return [...this.rows, ...this.earlier].some((r) => !(byLink && r.status === 'needs-human') && (r.key === keyOf(job) || r.key === whole) && this.now() - r.at < days * DAY);
  }
  // Applications to one company in the last so many days.
  countCompany(job, days) {
    const company = keyOf({ company: job.company }); // ends in |, so Acme never matches Acme Two
    return [...this.rows, ...this.earlier].filter((r) => r.status !== 'needs-human' && r.key.startsWith(company) && this.now() - r.at < days * DAY).length;
  }
  countToday() {
    return this.rows.filter((r) => !['manual', 'needs-human'].includes(r.status) && localDay(r.at) === localDay(this.now())).length;
  }
  // Jobs you applied to yourself: blocks repeats, but doesn't use up the daily limit.
  logManual(job) {
    this.finish(this.start(job, null), 'manual');
  }
  start(job, resume) {
    const row = { key: keyOf(job), company: job.company, title: job.title, url: job.url, resume, at: this.now(), status: 'submitting' };
    this.rows.push(row);
    this.save();
    return row;
  }
  finish(row, status) {
    row.status = status;
    this.save();
  }
  save() {
    fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(this.rows, null, 2));
    fs.renameSync(`${this.file}.tmp`, this.file);
  }
}
module.exports = { Ledger, keyOf };
