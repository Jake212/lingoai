// Maps a form question to a truthful answer from the profile. null means "a person must answer".
const DECLINE = [/decline|prefer not|(don.?t|do not) (wish|want)|not to (say|answer|disclose)/i];
const YES = [/^yes\b/i];
const NO = [/^no\b/i];
const FOREIGN = /\b(uk|united kingdom|eu|european|canada|germany|ireland|france|spain|netherlands|india|mexico|singapore|australia)\b/i;

function answer(label, p, job) {
  const q = label.replace(/\s+/g, ' ').trim();
  for (const c of p.customAnswers || []) {
    if (c.company && c.company.toLowerCase() !== (job.company || '').toLowerCase()) continue;
    if (new RegExp(c.question, 'i').test(q)) return { text: c.answer, pick: [new RegExp(`^${c.answer.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i')] };
  }
  const text = (v) => (v ? { text: v, pick: [new RegExp(v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')] } : null);

  if (/sponsor|visa|authori[sz]ed|authori[sz]ation|legally (able|eligible|permitted)|eligible to work|right to work/i.test(q)) {
    // The profile only states US status, so it cannot answer for other countries.
    if (job.region === 'EU' || !job.region || FOREIGN.test(q) || !p.usCitizen) return null;
    if (/without\b.*(sponsor|visa)/i.test(q)) return { text: 'Yes', pick: YES };
    const sponsor = /sponsor|visa/i.test(q);
    const authorised = /authori[sz]ed|legally|eligible to work|right to work/i.test(q);
    if (sponsor && !authorised && /requir|need/i.test(q)) return { text: 'No', pick: NO };
    if (authorised && !sponsor) return { text: 'Yes', pick: YES };
    return null; // two questions in one, or unfamiliar wording
  }
  if (/hispanic|latin[oax]/i.test(q)) return p.hispanic === false ? { pick: NO } : { pick: DECLINE };
  if (/\brace\b|ethnicit/i.test(q)) return { pick: p.race ? [new RegExp(p.race, 'i')] : DECLINE };
  if (/disabilit/i.test(q)) return { pick: p.disabled === false ? [/^no\b/i, /do not have a disability/i] : DECLINE };
  if (/gender|veteran|military|sexual orientation|lgbt|pronoun/i.test(q)) return { pick: DECLINE };

  if (/^(legal )?first name/i.test(q)) return text(p.firstName);
  if (/^(legal )?last name|^surname/i.test(q)) return text(p.lastName);
  if (/^preferred (first )?name/i.test(q)) return text(p.firstName);
  if (/^(full |legal )*name\W*$/i.test(q)) return text(`${p.firstName} ${p.lastName}`);
  if (/full legal name/i.test(q)) return text(`${p.firstName} ${p.lastName}`);
  if (/^e-?mail/i.test(q)) return text(p.email);
  if (/^(mobile |cell )?phone/i.test(q)) return text(p.phone);
  if (/linked ?in/i.test(q)) return text(p.linkedin);
  if (/^(location|city|current location)\b|where are you (currently )?(based|located)/i.test(q)) return text(p.location);
  if (/^country\W*$|country of residence|(which|what) country (do you (live|reside)|are you (based|located))/i.test(q)) return text(p.country);
  if (/^(current|most recent) (company|employer)/i.test(q)) return text(p.currentCompany);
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
module.exports = { answer, choose };
