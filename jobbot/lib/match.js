// Decides whether a job fits, and which resume suits it.
const FAMILIES = {
  ai: /\b(ai|a\.i\.|llm|genai|automation|prompt)\b/i,
  compliance: /\b(collections?|recovery|recoveries|delinquen\w*|compliance|loss mitigation)\b/i,
  retention: /\b(customer|client|merchant|support|retention|account manage\w*)\b/i,
  operations: /\b(operations|ops|credit|underwrit\w*|risk|program manager|lending|loan|process|quality|fraud|disputes?)\b/i,
};
const WRONG_ROLE = /\b(engineer\w*|developer|scientist|research\w*|designer|architect|counsel|attorney|recruit\w*|intern|internship|student|trainee|office (?:operations |operations and facilities )?manager|apprentice|vp|vice president|chief|sales|account executive|accountant|accounting|marketing|devops|mlops|product manager|technical program|security|sox|cyber\w*|legal|law|political|policy|privacy|tax|treasury|payroll|facilities|workplace|people|talent|hr|data cent\w*|hardware|supply chain|infrastructure|director|head of|gtm|revenue|partner\w*|public sector|government)\b/i;

const NY = /new york|\bnyc\b|brooklyn|manhattan/i;
const US = /united states|\busa?\b|\bu\.s\.|san francisco|bay area|los angeles|seattle|austin|boston|chicago|denver|miami|atlanta|dallas|washington,? d\.?c|salt lake|philadelphia|san diego|san jose|palo alto|mountain view|oakland|portland|charlotte|raleigh|nashville|phoenix|houston|, ?(ny|ca|wa|tx|ma|il|co|fl|ga|dc|ut|pa|or|nc|tn|az|nj|va)\b/i;
const EUROPE = /london|united kingdom|\buk\b|dublin|ireland|berlin|munich|germany|amsterdam|netherlands|paris|france|madrid|barcelona|spain|lisbon|portugal|stockholm|sweden|copenhagen|denmark|zurich|switzerland|milan|italy|warsaw|poland|vienna|austria|brussels|belgium|helsinki|finland|oslo|norway|luxembourg|prague|europe|emea/i;

function region(location = '') {
  if (NY.test(location)) return 'NY';
  if (US.test(location)) return 'US';
  if (EUROPE.test(location)) return 'EU';
  return null;
}

function classify(job) {
  if (WRONG_ROLE.test(job.title)) return null;
  const inTitle = Object.keys(FAMILIES).filter((k) => FAMILIES[k].test(job.title));
  if (!inTitle.length) return null;
  const scores = {};
  for (const [k, re] of Object.entries(FAMILIES)) {
    const hits = (job.text || '').match(new RegExp(re.source, 'gi')) || [];
    scores[k] = (inTitle.includes(k) ? 10 : 0) + Math.min(hits.length, 8);
  }
  const resume = inTitle.reduce((a, b) => (scores[b] > scores[a] ? b : a));
  const where = { NY: 15, US: 5, EU: 0 }[region(job.location)] ?? 0;
  return { resume, score: Object.values(scores).reduce((a, b) => a + b, 0) + where };
}

const CURRENCY = { $: 'USD', '£': 'GBP', '€': 'EUR' };
function salaryFromText(text = '') {
  const money = String.raw`(\d{1,3}(?:,\d{3})+|\d{2,6})(?:\.\d+)?\s*(k)?`;
  const re = new RegExp(String.raw`([$£€])\s*${money}\s*(?:usd|gbp|eur)?\s*((?:\/|per |an )\s*(?:year|yr|annum|hour|hr))?\s*(?:-|–|—|to|and)\s*[$£€]?\s*${money}`, 'gi');
  const out = [];
  let last = 0;
  for (const m of text.matchAll(re)) {
    // The words just before a range often say which states it covers.
    const label = text.slice(Math.max(last, m.index - 80), m.index);
    last = m.index + m[0].length;
    const kilo = m[3] || m[6];
    const num = (s) => Number(s.replace(/,/g, '')) * (kilo ? 1000 : 1);
    const min = num(m[2]);
    const max = num(m[5]);
    if (max < min) continue;
    const after = text.slice(m.index + m[0].length, m.index + m[0].length + 30);
    if (min >= 15000) out.push({ min, max, currency: CURRENCY[m[1]], unit: 'year', label });
    else if (min >= 15 && max < 1000 && (/h/i.test(m[4] || '') || /^\W*(usd)?\W*(per |an |\/ ?)?(hour|hr)/i.test(after))) {
      out.push({ min, max, currency: CURRENCY[m[1]], unit: 'hour', label });
    }
  }
  if (out.length) return out;
  // Currency as letters, before or after: "compensation: 85,000 - 120,000 EUR", "salary range (USD): 110K - 160K".
  const code = '(USD|EUR|GBP|CAD|CHF|PLN|SEK|DKK)';
  const named = new RegExp(String.raw`\b(?:salary|compensation|pay)\b[^.$£€\d]{0,60}?(?:\b${code}\b\)?)?\s*:?\s*${money}\s*(?:-|–|—|to)\s*${money}\s*${code}?`, 'gi');
  for (const m of text.matchAll(named)) {
    const currency = (m[1] || m[6])?.toUpperCase();
    const num = (s) => Number(s.replace(/,/g, '')) * (m[3] || m[5] ? 1000 : 1);
    const after = text.slice(m.index + m[0].length, m.index + m[0].length + 20);
    if (currency && num(m[2]) >= 15000 && num(m[4]) >= num(m[2]) && !/month/i.test(after)) out.push({ min: num(m[2]), max: num(m[4]), currency, unit: 'year', label: '' });
  }
  if (out.length) return out;
  // A single figure, such as "salary starting at $95,000".
  const one = new RegExp(String.raw`\b(?:salary|compensation|pay|starting (?:at|from)|earn|base)\b[^.$£€]{0,60}([$£€])\s*${money}\s*(?:usd|gbp|eur)?\s*((?:\/|per |an )\s*(?:hour|hr))?`, 'gi');
  for (const m of text.matchAll(one)) {
    const n = Number(m[2].replace(/,/g, '')) * (m[3] ? 1000 : 1);
    if (m[4] ? n >= 15 && n < 1000 : n >= 30000 && n < 1000000) out.push({ min: n, max: n, currency: CURRENCY[m[1]], unit: m[4] ? 'hour' : 'year', label: '' });
  }
  return out;
}

// Ranges must start at the floor and reach the target. A New York range wins if one is labelled.
// Jobs that would mean moving must also reach relocateAbove.
function salaryCheck(ranges, cfg, location = 'New York') {
  if (!ranges.length) return cfg.applyIfSalaryUnlisted ? { ok: true, unlisted: true } : { ok: false, why: 'salary not listed' };
  const ny = ranges.filter((r) => /new york|\bNYC?\b/i.test(r.label || ''));
  const pool = ny.length ? ny : ranges;
  const tops = [];
  for (const r of pool) {
    const rate = cfg.usdPer[r.currency];
    if (!rate) return { ok: false, why: `no ${r.currency} exchange rate in config` };
    const hourly = r.unit === 'hour';
    if (r.min * rate < (hourly ? cfg.minHourly : cfg.minAnnual)) return { ok: false, why: 'salary below minimum' };
    if (!hourly && r.max * rate < cfg.minAnnualTop) return { ok: false, why: 'salary below minimum' };
    tops.push(r.max * rate * (hourly ? 2080 : 1));
  }
  const top = Math.min(...tops);
  if (needsMove(location) && top <= cfg.relocateAbove) return { ok: false, why: 'salary too low to relocate' };
  return { ok: true, top };
}

function needsMove(location) {
  const where = region(location);
  return where !== 'NY' && !(where === 'US' && /remote/i.test(location));
}

module.exports = { classify, region, salaryFromText, salaryCheck, needsMove };
