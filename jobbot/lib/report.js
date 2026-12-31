const path = require('path');

const line = (r) => `- ${r.job.title}, ${r.job.company} (${r.job.location})${r.resume ? ` [${r.resume} resume]` : ''}`
  + `${r.source ? `\n  Source: ${r.source}` : ''}${r.why ? `\n  Issue: ${r.why}` : ''}\n  Link: ${r.job.url}${r.letter ? `\n  Cover letter: ${path.basename(r.letter)}` : ''}`;
const section = (title, rows) => (rows.length ? `${title}\n${rows.map(line).join('\n')}\n\n` : '');

function render(r) {
  return `${r.submit ? `Applied to ${r.applied.length} job(s) this run. Daily limit: ${r.limit}.` : 'Preview only. Nothing was submitted.'}\n\n`
    + section('BLOCKED: PLEASE APPLY BY HAND', r.blocked)
    + section('APPLIED', r.applied) + section('WOULD APPLY', r.planned)
    + section('NEEDS AN ANSWER FROM YOU (or apply by hand)', r.snags)
    + section('SKIPPED (too many office days)', r.skipped)
    + section('MORE LEADS FROM JOB BOARDS (apply by hand)', r.leads)
    + section('GOOD FIT, PAY COULD NOT BE CHECKED (not applied)', r.unlisted.slice(0, 15))
    + (r.errors.length ? `SOURCE PROBLEMS\n${r.errors.map((e) => `- ${e}`).join('\n')}\n` : '');
}

// Attaches the letters for jobs you may have to apply to yourself.
function message(r) {
  return {
    subject: r.submit ? `Job bot: ${r.applied.length} applied, ${r.blocked.length} to apply by hand` : 'Job bot preview',
    text: render(r),
    attachments: [...r.blocked, ...r.snags].filter((x) => x.letter).map((x) => ({ filename: path.basename(x.letter), path: x.letter })),
  };
}

async function email(msg, env = process.env) {
  if (!env.JOBBOT_SMTP_USER || !env.JOBBOT_SMTP_PASS) return false;
  const t = require('nodemailer').createTransport({
    host: env.JOBBOT_SMTP_HOST || 'smtp.gmail.com', port: 465, secure: true,
    auth: { user: env.JOBBOT_SMTP_USER, pass: env.JOBBOT_SMTP_PASS },
  });
  await t.sendMail({ from: env.JOBBOT_SMTP_USER, to: env.JOBBOT_ALERT_TO || env.JOBBOT_SMTP_USER, ...msg });
  return true;
}
module.exports = { render, message, email };
