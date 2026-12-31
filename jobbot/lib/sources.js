// Reads openings from companies' public job feeds (Greenhouse, Ashby, Lever) and from job boards that share theirs.
const { salaryFromText } = require('./match');
const API = 'https://boards-api.greenhouse.io/v1/boards';

function plain(html = '') {
  const decode = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ').replace(/&mdash;/g, '—').replace(/&ndash;/g, '–').replace(/&amp;/g, '&');
  return decode(decode(html).replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ');
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Waits when a site says to slow down, instead of hammering it.
async function get(url) {
  for (let tries = 0; ; tries++) {
    const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
    if (res.ok) return res;
    if (res.status !== 429 || tries === 3) throw new Error(`HTTP ${res.status}`);
    await sleep(Math.min(Number(res.headers.get('retry-after')) || 5 * 2 ** tries, 30) * 1000);
  }
}
const getJson = async (url) => (await get(url)).json();

// Like Promise.allSettled over a list, but only a few at a time.
async function pool(items, fn, size = 4) {
  const out = [];
  let next = 0;
  await Promise.all(Array.from({ length: size }, async () => {
    while (next < items.length) {
      const i = next++;
      try { out[i] = { status: 'fulfilled', value: await fn(items[i]) }; } catch (reason) { out[i] = { status: 'rejected', reason }; }
    }
  }));
  return out;
}

async function greenhouse(board) {
  const { jobs } = await getJson(`${API}/${encodeURIComponent(board)}/jobs?content=true`);
  return jobs.map((j) => ({
    id: j.id, kind: 'greenhouse', board, company: (j.company_name || board).trim(), title: j.title.trim(),
    location: j.location?.name || '', url: j.absolute_url, text: plain(j.content),
    applyUrl: `https://boards.greenhouse.io/embed/job_app?for=${encodeURIComponent(board)}&token=${j.id}`,
  }));
}

// https://developers.ashbyhq.com/docs/public-job-posting-api
async function ashby(board, name) {
  const { jobs } = await getJson(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(board)}?includeCompensation=true`);
  return jobs.filter((j) => j.isListed !== false).map((j) => {
    const places = [j.location, ...(j.secondaryLocations || []).map((s) => s.location)].filter(Boolean).join('; ');
    const country = j.address?.postalAddress?.addressCountry;
    const ranges = (j.compensation?.compensationTiers || []).flatMap((t) => (t.components || [])
      .filter((c) => c.compensationType === 'Salary' && c.minValue && /^1 (year|hour)$/i.test(c.interval))
      .map((c) => ({ min: c.minValue, max: c.maxValue || c.minValue, currency: c.currencyCode, unit: /hour/i.test(c.interval) ? 'hour' : 'year', label: t.title || '' })));
    return {
      id: j.id, kind: 'ashby', board, company: name || board, title: j.title.trim(), url: j.jobUrl, applyUrl: j.applyUrl, ranges,
      location: `${places}${country ? `, ${country}` : ''}${j.workplaceType === 'Remote' ? ' (Remote)' : ''}`, text: plain(j.descriptionHtml || j.descriptionPlain),
    };
  });
}

// https://github.com/lever/postings-api
async function lever(board, name) {
  const jobs = await getJson(`https://api.lever.co/v0/postings/${encodeURIComponent(board)}?mode=json`);
  return jobs.map((j) => {
    const s = j.salaryRange;
    const unit = { 'per-year-salary': 'year', 'per-hour-wage': 'hour' }[s?.interval];
    return {
      id: j.id, kind: 'lever', board, company: name || board, title: j.text.trim(), url: j.hostedUrl, applyUrl: j.applyUrl,
      location: `${(j.categories?.allLocations || [j.categories?.location]).filter(Boolean).join('; ')}${j.country ? `, ${j.country}` : ''}${j.workplaceType === 'remote' ? ' (Remote)' : ''}`,
      ranges: unit && s.min ? [{ min: s.min, max: s.max || s.min, currency: s.currency, unit, label: '' }] : [],
      text: plain([j.descriptionPlain, ...(j.lists || []).map((l) => `${l.text} ${l.content}`), j.additionalPlain, j.salaryDescriptionPlain].filter(Boolean).join(' ')),
    };
  });
}

async function salaryOf(job) {
  if (job.ranges) return job.ranges.length ? job.ranges : salaryFromText(job.text);
  const d = await getJson(`${API}/${encodeURIComponent(job.board)}/jobs/${job.id}?pay_transparency=true`);
  const listed = (d.pay_input_ranges || []).map((r) => {
    const min = r.min_cents / 100;
    return { min, max: r.max_cents / 100, currency: r.currency_type, unit: min < 1000 ? 'hour' : 'year', label: r.title };
  });
  return listed.length ? listed : salaryFromText(job.text);
}
async function requiredQuestions(job) {
  const d = await getJson(`${API}/${encodeURIComponent(job.board)}/jobs/${job.id}?questions=true`);
  return (d.questions || []).filter((q) => q.required).map((q) => q.label.replace(/\s+/g, ' ').trim()).filter((q) => !/^(resume|cv|cover letter)\b/i.test(q));
}

const SITE = 'https://www.builtinnyc.com';
const attr = (html) => plain(html).trim();

function parseBuiltInJob(html, url) {
  for (const m of html.matchAll(/<script[^>]*json[^>]*>([\s\S]*?)<\/script>/g)) {
    let d;
    try { d = JSON.parse(m[1]); } catch { continue; }
    const p = (d['@graph'] || [d]).find((x) => x['@type'] === 'JobPosting');
    if (!p) continue;
    const place = [].concat(p.jobLocation || [])[0]?.address || {};
    const pay = p.baseSalary?.value;
    return {
      company: attr(p.hiringOrganization?.name || 'Unknown'), title: attr(p.title), url, text: plain(p.description),
      location: [place.addressLocality, place.addressRegion, place.addressCountry].filter(Boolean).join(', '),
      ranges: pay?.minValue ? [{ min: pay.minValue, max: pay.maxValue, currency: p.baseSalary.currency, unit: /hour/i.test(pay.unitText) ? 'hour' : 'year' }] : [],
    };
  }
  return null;
}

// robots.txt allows /jobs pages 1-3 and /job/ pages, but not search URLs or apply redirects,
// so this only finds leads for you to open yourself.
async function builtin(wanted) {
  const links = new Set();
  for (const n of [1, 2, 3]) {
    const html = await (await get(`${SITE}/jobs?page=${n}`)).text();
    for (const m of html.matchAll(/href="(\/job\/([^"\/]+)\/\d+)"/g)) if (wanted(m[2].replace(/-/g, ' '))) links.add(SITE + m[1]);
  }
  const pages = await pool([...links], async (u) => parseBuiltInJob(await (await get(u)).text(), u), 2);
  return pages.map((r) => r.value).filter(Boolean);
}

// Boards that officially share their listings. They link to the board, not the employer, so these are leads to open yourself.
const DAYS = 3;
const fresh = (t) => Date.now() - Date.parse(t) < DAYS * 86400000;
const anywhere = (l) => (/worldwide|anywhere|north america|americas/i.test(l) ? `Remote US OK (${l})` : `${l} (Remote)`);

// https://github.com/remotive-com/remote-jobs-api (at most about 4 requests a day; name Remotive as the source)
async function remotive() {
  const { jobs } = await getJson('https://remotive.com/api/remote-jobs');
  return jobs.filter((j) => fresh(`${j.publication_date}Z`)).map((j) => ({
    company: j.company_name, title: j.title, url: j.url, location: anywhere(j.candidate_required_location || 'Worldwide'), text: plain(j.description), ranges: salaryFromText(j.salary || ''),
  }));
}

// https://weworkremotely.com/remote-job-rss-feed (link back to We Work Remotely)
function parseWwr(xml) {
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(([, item]) => {
    const tag = (t) => plain(item.match(new RegExp(`<${t}>([\\s\\S]*?)</${t}>`))?.[1] || '').trim();
    const [company, ...title] = tag('title').split(': ');
    const text = tag('description');
    return { company, title: title.join(': '), url: tag('link'), location: anywhere(tag('region') || 'Anywhere'), text, ranges: salaryFromText(text), at: tag('pubDate') };
  });
}
const weworkremotely = async () => parseWwr(await (await get('https://weworkremotely.com/remote-jobs.rss')).text()).filter((j) => fresh(j.at));

// https://4dayweek.io/developers (60 requests a minute; link back to 4dayweek.io)
async function fourDayWeek() {
  const { data } = await getJson(`https://4dayweek.io/api/v2/jobs?limit=100&posted_after=${DAYS}&country=United%20States&category=operations,customer-success,finance`);
  return data.map((j) => ({
    company: j.company?.name || 'Unknown', title: j.title, url: j.url, text: plain(j.description),
    location: `${(j.locations || []).map((l) => [l.city, l.state, l.country || l.continent].filter(Boolean).join(', ')).join('; ')}${j.work_arrangement === 'remote' ? ' (Remote)' : ''}`,
    ranges: j.salary_min && /year|hour/.test(j.salary_period) ? [{ min: j.salary_min / 100, max: (j.salary_max || j.salary_min) / 100, currency: j.salary_currency, unit: j.salary_period }] : [],
  }));
}
const leadBoards = { 'Built In NYC': builtin, Remotive: remotive, 'We Work Remotely': weworkremotely, '4 Day Week': fourDayWeek };

module.exports = { ashby, lever, parseWwr, leadBoards, requiredQuestions, builtin, parseBuiltInJob, greenhouse, salaryOf, plain, pool, get };
