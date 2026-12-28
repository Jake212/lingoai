// Reads openings from Greenhouse's public job board API.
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
    id: j.id, board, company: j.company_name || board, title: j.title.trim(),
    location: j.location?.name || '', url: j.absolute_url, text: plain(j.content),
    applyUrl: `https://boards.greenhouse.io/embed/job_app?for=${encodeURIComponent(board)}&token=${j.id}`,
  }));
}

async function salaryOf(job) {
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

module.exports = { requiredQuestions, builtin, parseBuiltInJob, greenhouse, salaryOf, plain, pool, get };
