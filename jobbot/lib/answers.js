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
  if (/tuesdays? (through|to) thursdays?/i.test(q)) return 3;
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

  // Export-control questions. "Another country that is NOT Iran..." asks something else, so it stays with the person.
  if ((/\bcuba\b/i.test(q) && /citizen|resident/i.test(q) || /any of the below applies to you\b.*\bsanctions/i.test(q)) && !/additional|\bnot (iran|cuba)|first\?/i.test(q)) {
    return p.sanctionedCountryTies === false ? { text: 'No', pick: [/^none of the above/i, NO[0]] } : null;
  }
  if (p.sanctionedCountryTies === false && p.usCitizen && /^if you selected a response to the prior question other than .none of the above/i.test(q)) {
    return { pick: [/^(none of the above|n\/?a\b|not applicable)/i, /^u\.?s\.? citizen/i] };
  }
  // Facts that follow from being a US citizen, for jobs in the US.
  if (p.usCitizen && /^\W*are you a us person\W*$/i.test(q)) return yes;
  if (p.usCitizen && ['NY', 'US'].includes(job.region) && !FOREIGN.test(q)) {
    if (/^(citizenship status|work authori[sz]ation|which work authori[sz]ation best describes you|your authori[sz]ation to work in the country where you live\b.*)\W*$/i.test(q)) {
      return { pick: [/^(\(a\) )?(u\.s\.|united states|us) citizen/i, /^i am authori[sz]ed to work for any employer/i, /^i am authori[sz]ed to work in the country due to my nationality/i] };
    }
    if (/employment authori[sz]ation that is temporary/i.test(q)) return no;
    if (/^are you authori[sz]ed to work in the country in which this role is located/i.test(q)) return { text: 'Yes', pick: [/^yes\b/i, /^i am authori[sz]ed to work in the country/i] };
    if (/^(are you (currently )?legally (allowed|authori[sz]ed) to work in the country|do you currently have legal work authori[sz]ation in the country|if hired, can you produce acceptable evidence of your identity and authori[sz]ation)/i.test(q)) return yes;
  }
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
  // "Not a protected veteran" is a narrower statement than "not a veteran", so only that is claimed.
  if (/spouse|partner/i.test(q) && /veteran/i.test(q) && p.protectedVeteranSpouse === false && p.protectedVeteran === false) return { text: 'No', pick: [/^no\b/i, /\bnot\b.*\bspouse/i, ...DECLINE] };
  if (/veteran/i.test(q) && p.protectedVeteran === false) return { pick: [/\bnot a protected veteran/i, ...(/protected/i.test(q) ? NO : []), ...DECLINE] };
  if (/gender|veteran|military|sexual orientation|lgbt|pronoun/i.test(q)) return { pick: DECLINE };

  // Optional updates and marketing: declined.
  if (/^(would you like to receive marketing|opt in to receive text|please email me about future|can \w+ text you)/i.test(q)) return no;
  // Arbitration and other terms are always left to the person.
  if (/arbitrat|background check|marketing|text messages?|\bsms\b|talent (pool|community)|future (roles|opportunities)/i.test(q)) return null;
  if (/privacy (notice|policy|statement)|(process|collect|stor)\w*\b.*\b(personal (information|data)|my (data|information|responses))/i.test(q)) return p.acceptPrivacyNotices ? AGREE : null;
  if (/certify|(information|answers|statements).*\b(true|accurate)\b/i.test(q)) return p.certifyTruthful && /true|accurate|truthful/i.test(q) ? AGREE : null;
  if (/consent|acknowledge receipt|confirm receipt|policy/i.test(q)) return null;

  // Asks whether an agreement would stop you taking this job, not whether you have ever signed one.
  if (/bound by any agreements?\b.*\brestrict your ability to work/i.test(q)) return p.restrictiveAgreements === false ? no : null;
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

  // The same work history answers these, for this company and the others they name.
  if (p.pastEmployers && employer && !p.pastEmployers.some((e) => e.toLowerCase().startsWith(employer))
    && (/^have you ever worked for our company before/i.test(q) || /^have you ever provided any contract work for\b/i.test(q)
      || /^are you currently or have you ever provided services to\b.*\b(consultant|contractor)/i.test(q)
      || /^are you currently an? \b.*\bemployee\W*$/i.test(q)
      || /^have you ever been an employee\b.*\bof alphabet\W*$/i.test(q)
      || /^are you currently employed with or have been employed by deloitte/i.test(q))) return { text: 'No', pick: NO };

  if (employer && q.toLowerCase().includes(employer) && /interviewed (at|with|for)/i.test(q) && !/work|employ|appl(y|ied)/i.test(q)) {
    return (p.neverInterviewedAt || []).includes(employer) ? no : null;
  }

  if (/^are you (currently )?(a |an )?(current )?(close relative of a )?government official\b/i.test(q)) {
    return p.governmentOfficial === false ? { text: 'No', pick: NO } : null;
  }
  if (/^can you perform (all of )?(the|these) essential functions of (the|this) (job|role)/i.test(q)) return p.canDoEssentialFunctions ? yes : null;
  if (/^do you have any outside business activit/i.test(q)) return p.outsideRoles ? yes : null;
  if (/^may we contact your current employer/i.test(q)) return p.contactEmployer ? yes : null;
  if (/^(when (can|could|would) you (be available to |be able to )?start\b|(what is your )?(earliest|available|desired) (possible )?start date)/i.test(q)) return p.startDate ? { text: p.startDate } : null;

  const inReach = job.region === 'NY' || job.remote || job.payTop > p.relocateAbove;
  const days = officeDays(q);
  if (days !== null) {
    const cityFits = NY.test(q) || !OTHER_CITY.test(q);
    return p.maxOfficeDays && days <= p.maxOfficeDays && inReach && cityFits ? yes : null;
  }
  if (/^if you are not .*(nyc|new york)/i.test(q)) return { pick: [/n\/?a|not applicable|already|currently (based|live)/i, /^no$/i] };
  if (/currently (based|live|located|reside).*(nyc|new york)/i.test(q) && !/relocat/i.test(q)) return yes;
  if (/(live in|located in|based in).*relocat/i.test(q) && job.region === 'NY' && (NY.test(q) || !OTHER_CITY.test(q))) return yes;
  if (/^do you currently reside in the location specified for this role/i.test(q)) return job.region === 'NY' ? yes : null;
  if (/(open|willing) to relocat/i.test(q)) return job.payTop > p.relocateAbove ? yes : null;
  if (/^(home )?address line 1\W*$|^(street|home) address\W*$/i.test(q)) return p.street ? { text: p.street } : null;
  if (/^what is your (primary |current )?(mailing|home) address/i.test(q)) return p.street && p.zip ? { text: `${p.street}, New York, NY ${p.zip}` } : null;
  if (/^(home address )?(zip|postal)\b[^?]*code\b|^what.s your (zip|postal) ?code|zip code of your primary residence/i.test(q)) return p.zip ? { text: p.zip } : null;
  if (/^(home address |current )?(state|state\/province|province\/state|region \(state\/county\/province\))\W*$|select (the|your) (current )?state (where|of)\b.*resid/i.test(q)) return text(p.state);
  if (/^(home address |current )city\W*$/i.test(q)) return text(p.location);
  if (/^home address country\W*$/i.test(q)) return text(p.country);
  if (/^what time ?zone (do you live|are you)/i.test(q)) return p.timezone ? { text: p.timezone, pick: [/^(est|et|eastern)\b/i] } : null;
  if (/^please confirm your city, state and time zone/i.test(q)) return p.timezone ? { text: `${p.location}, ${p.state}, ${p.timezone}` } : null;
  if (/highest level of (completed )?education/i.test(q)) return p.education ? { text: p.education, pick: [new RegExp(`^${p.education.split(/\W/)[0]}\\b`, 'i')] } : null;
  // Greenhouse's education section. Work history has the same date labels, so lib/apply.js adds the word Education.
  const like = (s) => new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  if (/^school( name)?\W*$/i.test(q)) return p.school ? { text: p.school, search: p.school, pick: [like(p.school)] } : null;
  if (/^degree\W*$/i.test(q)) return p.degree ? { text: p.degree, pick: [like(p.degree), new RegExp(`^${p.degree.split(/\W/)[0]}\\b`, 'i')] } : null;
  if (/^(discipline|major|field of study)\W*$/i.test(q)) return p.major ? { text: p.major, pick: [new RegExp(`^${like(p.major).source}$`, 'i')] } : null;
  if (/^education end date year\W*$/i.test(q)) return p.graduationYear ? { text: String(p.graduationYear) } : null;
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
  if (/^(location|city|current location)\b|where are you (currently )?(based|located)|^what is your current location/i.test(q)) return text(p.location);
  if (/^country\W*$|country of residence|(which|what) country (do you (live|reside)|are you (based|located))/i.test(q)) return text(p.country);
  if (/^(current|most recent)(\/last)? (company|employer)|where have you most recently worked|^(who|what) is (your |the name of your )current or most recent employer|^please provide the name of your current \(or most recent\) company/i.test(q)) return text(p.currentCompany);
  if (/^(what is your )?(current|most recent)( or most recent)? (job )?title/i.test(q)) return text(p.currentTitle);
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
