const line = (r) => `- ${r.job.title}, ${r.job.company} (${r.job.location})${r.resume ? ` [${r.resume} resume]` : ''}${r.why ? `\n  ${r.why}` : ''}\n  ${r.job.url}${r.letter ? `\n  Letter: ${r.letter}` : ''}`;
const section = (title, rows) => (rows.length ? `${title}\n${rows.map(line).join('\n')}\n\n` : '');

function render(r) {
  return `${r.submit ? `Applied to ${r.applied.length} job(s) this run. Daily limit: ${r.limit}.` : 'Preview only. Nothing was submitted.'}\n\n`
    + section('APPLIED', r.applied) + section('WOULD APPLY', r.planned) + section('SNAGS: NEED YOU', r.snags)
    + section('SKIPPED (too many office days)', r.skipped)
    + section('BUILT IN NYC LEADS (apply by hand)', r.leads)
    + section('GOOD FIT, SALARY NOT LISTED (not applied)', r.unlisted.slice(0, 15))
    + (r.errors.length ? `SOURCE PROBLEMS\n${r.errors.map((e) => `- ${e}`).join('\n')}\n` : '');
}

async function email(subject, text, env = process.env) {
  if (!env.JOBBOT_SMTP_USER || !env.JOBBOT_SMTP_PASS) return false;
  const t = require('nodemailer').createTransport({
    host: env.JOBBOT_SMTP_HOST || 'smtp.gmail.com', port: 465, secure: true,
    auth: { user: env.JOBBOT_SMTP_USER, pass: env.JOBBOT_SMTP_PASS },
  });
  await t.sendMail({ from: env.JOBBOT_SMTP_USER, to: env.JOBBOT_ALERT_TO || env.JOBBOT_SMTP_USER, subject, text });
  return true;
}
module.exports = { render, email };
