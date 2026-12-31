// Maps a form question to a truthful answer from the profile. null means "a person must answer".
const DECLINE = [/decline|prefer not|(don.?t|do not) (wish|want)|not to (say|answer|disclose)/i];
const YES = [/^yes\b/i];
const NO = [/^no\b/i];
const NY = /new york|\bnyc\b|\bny\b/i;
const OTHER_CITY = /san francisco|\bsf\b|chicago|seattle|austin|boston|denver|los angeles|menlo park|miami|atlanta|dallas|washington/i;
const NUMBERS = { one: 1, two: 2, three: 3, four: 4, five: 5 };
const yes = { text: 'Yes', pick: YES };
const no = { text: 'No', pick: NO };
const AGREE = { text: 'Yes', pick: [/^yes\b/i, /^(i )?(agree|accept|acknowledge|confirm|consent|certify)\b/i, /^(by checking this box|i have read|i understand)/i] };

// How many office days a week a question asks for, or null if it doesn't say.
function officeDays(q) {
  if (!/office|in.person|on.?site|hybrid|flexwork/i.test(q)) return null;
  const pct = q.match(/(\d{1,3})\s*%/);
  if (pct) return Number(pct[1]) / 20;
  const m = q.match(/\b(\d|one|two|three|four|five)\s*(?:\+|x|times|(?:full )?days?)/i);
  return m ? NUMBERS[m[1].toLowerCase()] || Number(m[1]) : null;
}
const FOREIGN = /\b(uk|united kingdom|eu|european|canada|germany|ireland|france|spain|netherlands|india|mexico|singapore|australia)\b/i;

function answer(label, p, job) {
  const q = label.replace(/\s+/g, ' ').trim();
  for (const c of p.customAnswers || []) {
    if (c.company && c.company.toLowerCase() !== (job.company || '').toLowerCase()) continue;
    if (c.region && c.region !== job.region) continue;
    if (new RegExp(c.question, 'i').test(q)) return { text: c.answer, pick: [new RegExp(`^${c.answer.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i')] };
  }
  if (/^if (you answered )?.?yes\b/i.test(q)) return null; // a follow-up we have nothing to add to
  if (q === 'Text message consent') return { pick: NO }; // Ashby's optional text-message box: always declined
  const text = (v) => (v ? { text: v, pick: [new RegExp(v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')] } : null);

  if (/sponsor|visa|authori[sz]ed|authori[sz]ation|legally (able|eligible|permitted)|eligible to work|right to work/i.test(q)) {
    // One question about needing sponsorship, even if it also says "to work legally".
    const plainSponsor = /^(will|do) you\b[^?]*\brequire\b[^?]*\b(sponsor|visa)/i.test(q) && !/without|authori[sz]ed/i.test(q);
    if (job.region === 'EU' && p.europeNeedsSponsorship && !/united states|\bu\.?s\b/i.test(q)) {
      if (plainSponsor) return yes;
      if (/without\b.*(sponsor|visa)/i.test(q)) return no;
      const asksSponsor = /sponsor|visa/i.test(q);
      const asksRight = /authori[sz]ed|legally|eligible to work|right to work/i.test(q);
      if (asksSponsor && !asksRight && /requir|need/i.test(q)) return yes;
      return asksRight && !asksSponsor ? no : null;
    }
    // Otherwise the profile only states US status.
    if (job.region === 'EU' || !job.region || FOREIGN.test(q) || !p.usCitizen) return null;
    if (plainSponsor) return no;
    if (/without\b.*(sponsor|visa)/i.test(q)) return { text: 'Yes', pick: YES };
    const sponsor = /sponsor|visa/i.test(q);
    const authorised = /authori[sz]ed|legally|eligible to work|right to work/i.test(q);
    if (sponsor && !authorised && /requir|need/i.test(q)) return { text: 'No', pick: NO };
    if (authorised && !sponsor) return { text: 'Yes', pick: YES };
    return null; // two questions in one, or unfamiliar wording
  }
  if (/hispanic|latin[oax]/i.test(q)) return p.hispanic === false ? { pick: NO } : { pick: DECLINE };
  if (/\brace\b|ethnicit/i.test(q)) return { pick: p.race ? [new RegExp(p.race.replace(/ or /i, '\\s*(?:or|/|and)\\s*'), 'i'), new RegExp(`^${p.race.split(' ')[0]}\\b`, 'i')] : DECLINE };
  if (/disabilit/i.test(q)) return { pick: p.disabled === false ? [/^no\b/i, /do not have a disability/i] : DECLINE };
  if (/gender|veteran|military|sexual orientation|lgbt|pronoun/i.test(q)) return { pick: DECLINE };

  // Arbitration and other terms are always left to the person.
  if (/arbitrat|background check|marketing|text messages?|\bsms\b|talent (pool|community)|future (roles|opportunities)/i.test(q)) return null;
  if (/privacy (notice|policy|statement)|(process|collect|stor)\w*\b.*\b(personal (information|data)|my (data|information|responses))/i.test(q)) return p.acceptPrivacyNotices ? AGREE : null;
  if (/certify|(information|answers|statements).*\b(true|accurate)\b/i.test(q)) return p.certifyTruthful && /true|accurate|truthful/i.test(q) ? AGREE : null;
  if (/consent|acknowledge receipt|confirm receipt|policy/i.test(q)) return null;

  if (/non.?compete|non.?solicit/i.test(q)) return p.nonCompete === false && !/confidential|non.?disclosure|\bnda\b/i.test(q) ? no : null;
  if (/(salary|compensation|pay)\b.*(expect|desire|require|target)|(expect|desire|target)\w*\b.*(salary|compensation|pay\b)/i.test(q)) {
    if (!p.salaryExpectation || /current|previous|hour/i.test(q) || job.region === 'EU') return null;
    const k = p.salaryExpectation / 1000;
    return { text: `$${p.salaryExpectation.toLocaleString('en-US')}`, number: String(p.salaryExpectation), pick: [new RegExp(`^\\$?${k}(,?000|k)`, 'i')] };
  }

  const employer = (job.company || '').toLowerCase().split(/[\s,]+/)[0];
  if (p.pastEmployers && employer && q.toLowerCase().includes(employer) && /\b(worked (for|at)|been employed|employed (by|at))\b/i.test(q)
    && !/interview|appl(y|ied)|relative|family|friend|government|vendor/i.test(q)) {
    return p.pastEmployers.some((e) => e.toLowerCase().startsWith(employer)) ? { text: 'Yes', pick: YES }
      : { text: 'No', pick: [/^no\b/i, /^(i )?have (not|never) (previously )?(been employed|worked)/i, /^i have (not|never)\b/i] };
  }

  if (employer && q.toLowerCase().includes(employer) && /interviewed (at|with|for)/i.test(q) && !/work|employ|appl(y|ied)/i.test(q)) {
    return (p.neverInterviewedAt || []).includes(employer) ? no : null;
  }

  const inReach = job.region === 'NY' || job.remote || job.payTop > p.relocateAbove;
  const days = officeDays(q);
  if (days !== null) {
    const cityFits = NY.test(q) || !OTHER_CITY.test(q);
    return p.maxOfficeDays && days <= p.maxOfficeDays && inReach && cityFits ? yes : null;
  }
  if (/^if you are not .*(nyc|new york)/i.test(q)) return { pick: [/n\/?a|not applicable|already|currently (based|live)/i, /^no$/i] };
  if (/currently (based|live|located|reside).*(nyc|new york)/i.test(q) && !/relocat/i.test(q)) return yes;
  if (/(live in|located in|based in).*relocat/i.test(q) && job.region === 'NY' && (NY.test(q) || !OTHER_CITY.test(q))) return yes;
  if (/(open|willing) to relocat/i.test(q)) return job.payTop > p.relocateAbove ? yes : null;
  if (/(which|what).*\bstate\b.*(reside|live|located|based)/i.test(q)) return text(p.state);
  if (/which location are you applying/i.test(q)) return { pick: job.region === 'NY' ? [NY] : job.remote ? [/remote/i] : [] };
  if (/where do you (intend|plan) (to work|on working)/i.test(q)) return job.region === 'NY' || job.remote ? text(p.location) : null;
  if (/at least 18/i.test(q)) return yes;
  if (/how did you (first )?(hear|learn)/i.test(q)) return { text: 'Company careers page', pick: [/career|company (web)?site|^website/i] };

  if (/^(what is your )?(legal )?first name/i.test(q)) return text(p.firstName);
  if (/^(what is your )?(legal )?last name|^surname/i.test(q)) return text(p.lastName);
  if (/^preferred (first )?name/i.test(q)) return text(p.firstName);
  if (/^(full |legal )*name\W*$/i.test(q)) return text(`${p.firstName} ${p.lastName}`);
  if (/full legal name/i.test(q)) return text(`${p.firstName} ${p.lastName}`);
  if (/^e-?mail/i.test(q)) return text(p.email);
  if (/^(mobile |cell )?phone/i.test(q)) return text(p.phone);
  if (/linked ?in/i.test(q)) return text(p.linkedin);
  if (/^(location|city|current location)\b|where are you (currently )?(based|located)/i.test(q)) return text(p.location);
  if (/^country\W*$|country of residence|(which|what) country (do you (live|reside)|are you (based|located))/i.test(q)) return text(p.country);
  if (/^(current|most recent)(\/last)? (company|employer)|where have you most recently worked/i.test(q)) return text(p.currentCompany);
  if (/^(current|most recent) (job )?title/i.test(q)) return text(p.currentTitle);
  return null;
}

function choose(options, a) {
  for (const re of a?.pick || []) {
    const i = options.findIndex((o) => re.test(o.trim()));
    if (i >= 0) return i;
  }
  return -1;
}
module.exports = { officeDays, answer, choose };
