// Builds a cover letter PDF per job from the wording in private/letter.json.
const fs = require('fs');
const path = require('path');

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const cleanCompany = (s) => s.replace(/,?\s*(inc|llc|ltd|corp)\.?$/i, '').trim();
const cleanTitle = (s) => s.replace(/\s*\([^)]*\)\s*$/, '').trim();

function compose(job, family, content, now = new Date()) {
  const company = cleanCompany(job.company);
  const values = { company, title: cleanTitle(job.title), focus: content.focus[family] };
  const fill = (s) => s.replace(/\{(\w+)\}/g, (_, k) => {
    if (!values[k]) throw new Error(`cover letter has no value for {${k}}`);
    return values[k];
  });
  const rank = (b) => {
    const re = new RegExp(b.match, 'gi');
    return ((job.title.match(re) || []).length * 10) + Math.min((job.text?.match(re) || []).length, 9) + (b.families.includes(family) ? 5 : 0);
  };
  const strengths = content.strengths.map((b) => ({ ...b, rank: rank(b) })).sort((a, b) => b.rank - a.rank).slice(0, 3);
  return {
    date: now.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }),
    to: ['Hiring Team', job.company], greeting: fill(content.greeting), intro: fill(content.intro), leadIn: fill(content.leadIn),
    strengths: strengths.map((b) => ({ heading: b.heading, text: fill(b.text) })),
    why: fill(content.companyReasons[company] || content.defaultReason), closing: fill(content.closing),
  };
}

function fontFace(name, weight) {
  try {
    const file = require.resolve(`@fontsource/${name.toLowerCase()}/files/${name.toLowerCase()}-latin-${weight}-normal.woff2`);
    return `@font-face{font-family:${name};font-weight:${weight};src:url(data:font/woff2;base64,${fs.readFileSync(file).toString('base64')})}`;
  } catch { return ''; } // falls back to Georgia and Arial
}

function toHtml(l, p) {
  const para = (s) => `<p>${esc(s)}</p>`;
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>Cover Letter</title><style>
${fontFace('Lora', 700)}${fontFace('Inter', 400)}${fontFace('Inter', 700)}
body{font:10pt/1.45 Inter,Arial,sans-serif;color:#374151;margin:0}h1{font:700 17pt Lora,Georgia,serif;color:#111827;margin:0 0 5pt}
p{margin:0 0 10pt}ul{margin:0 0 10pt;padding-left:22pt}li{margin-bottom:5pt;break-inside:avoid}</style>
<h1>${esc(`${p.firstName} ${p.lastName}`)}</h1><p>${esc([p.letterLocation || p.location, p.phone, p.email].join(' • '))}</p>
${para(l.date)}<p>${l.to.map(esc).join('<br>')}</p>${para(l.greeting)}${para(l.intro)}${para(l.leadIn)}
<ul>${l.strengths.map((b) => `<li><b>${esc(b.heading)}:</b> ${esc(b.text)}</li>`).join('')}</ul>
${para(l.why)}${para(l.closing)}${para('Sincerely,')}${para(`${p.firstName} ${p.lastName}`)}</html>`;
}

async function writeLetter(browser, { job, family, content, profile, dir }) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${`${job.company} ${job.title}`.replace(/[^a-z0-9]+/gi, '_').slice(0, 90)}_${job.id || 'lead'}.pdf`);
  const page = await browser.newPage();
  try {
    await page.setContent(toHtml(compose(job, family, content), profile));
    await page.evaluate(() => document.fonts.ready);
    await page.pdf({ path: file, format: 'Letter', margin: { top: '0.8in', bottom: '0.8in', left: '1in', right: '1in' } });
  } finally { await page.close(); }
  return file;
}
module.exports = { compose, writeLetter };
