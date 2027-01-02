# Job bot

Finds jobs that fit, picks the best resume, fills in the application and emails you a daily report.
It stops at 7 applications a day and won't apply to the same company and title again within 30 days.

## What it covers

| Source | What the bot does |
|---|---|
| Companies' own job pages on Greenhouse, Ashby and Lever (lists in `config.json`) | Finds jobs and applies |
| Remotive, We Work Remotely, 4 Day Week | Reads their official feeds for leads from the last 3 days; you apply |
| Built In NYC | Finds leads on listing pages 1-3; you apply |
| LinkedIn, Glassdoor/Indeed | Nothing. LinkedIn bans automation, and Indeed bans bots that apply |
| AfroTech | Nothing. The careers page had no readable job list |

## Set up on your computer

Needs Node.js 22 or newer. In this folder:

    npm install
    npx playwright install chromium

This repository is public. Everything personal goes in `private/`, which git ignores:

- `private/profile.json`: your details, resumes and saved answers
- `private/resumes/`: the PDFs
- `private/letter.json`: cover letter wording. The bot fills in the job, picks the three best-matching
  strengths and saves each PDF in `private/letters/`. Add a sentence per employer under `companyReasons`.
- `private/.env`: email settings. For Gmail, use an app password, not your normal one:

      JOBBOT_SMTP_USER=you@gmail.com
      JOBBOT_SMTP_PASS=your-app-password

## Run

    npm run preview            # submits nothing
    npm run apply              # really applies
    npm run apply -- --show    # really applies, with the browser visible

To add a company, find its job page. The name after `greenhouse.io/`, `jobs.ashbyhq.com/` or `jobs.lever.co/`
goes in the matching list in `config.json`. Ashby and Lever entries also need the company's name.

To use specific Greenhouse, Ashby or Lever jobs instead of searching, add their links. These skip the salary and role
filters, but the daily limit and 30-day rule still apply:

    npm run apply -- --show https://job-boards.greenhouse.io/company/jobs/123

If you applied somewhere yourself, log it so the bot doesn't apply again for 30 days:

    node bot.js --applied https://job-boards.greenhouse.io/company/jobs/123

Watch the first real run with `--show`, and check that confirmation emails arrive, before scheduling it.

To run daily at 9:10 on a Mac or Linux, add this with `crontab -e` (use the path `which node` prints).
The computer must be awake at that time.

    10 9 * * * cd /path/to/jobbot && /path/to/node bot.js --submit

On Windows, use Task Scheduler to run `node bot.js --submit` in this folder.

## Saved answers

A job is a snag if any required question has no answer. The report lists each question.
Add answers to `customAnswers` in `profile.json`. `question` is a case-insensitive pattern, and
`company` (optional) limits an answer to one employer, and `region` ("NY", "US" or "EU") to one area:

    { "question": "how did you hear", "answer": "Company website" }
    { "company": "Figma", "question": "^why do you want", "answer": "..." }

For dropdowns, `answer` must match the start of the option. Patterns apply to every matching question,
so keep them specific, especially for legal agreements and certifications.

## Rules it follows

- For US jobs it states US citizenship: authorized, no sponsorship. For European jobs it says
  sponsorship is needed.
- Gender and similar questions get "decline to answer". Veteran questions do too, unless `protectedVeteran`
  is false in your profile; then it picks "I am not a protected veteran" where that choice exists.
- Address, zip, start date, education and time zone come from your profile. Without them, those questions are left to you.
- CAPTCHAs and emailed codes are left to you. With `--show` the window waits 10 minutes for a code.
  It doesn't wait for a CAPTCHA unless you gave it the job's link; after one on Ashby or Lever, other jobs
  there wait for another day. For anything left over, the daily email lists the job first, with its link, the issue and the cover letter,
  so you can apply by hand. Blocked jobs don't count toward the 7, and a run stops after 7 of them.
- A frozen page is dropped after 4 minutes, a run stops picking jobs after 90 minutes, and a stuck run ends itself
  after 3 hours, so it can't block the next day. Terminal shows each job as it goes.
- If a submission can't be confirmed, it counts toward both limits, so it is never sent twice.
- `companyLimits` holds limits employers have told you about, such as Robinhood's 3 per 90 days.
- One application per company per run (`maxPerCompanyPerRun`), then that company goes to the back of the line for 14 days
  (`companyRestDays`): it is used only if other companies can't fill the 7. Links you give skip this.
- Many Ashby employers limit applications. `ashbyLimits` keeps to the strictest limits seen: 2 per company in
  180 days, 15 days apart, and never the same role within a year. Links you give skip this check.
- Ashby and Lever only show their questions on the form, so the bot opens up to `maxFormsReadPerRun` new forms a
  run, reads them without uploading anything, and remembers them in `private/questions.json`.
- Ashby's optional text-message box is always declined.
- An entry in `private/applied-earlier.json` without a title makes the bot wait on that whole company.
- Pay ranges must start at $120,000 or more and reach $130,000 (or start at $70 an hour). A job that would
  mean moving must reach above $180,000. If no pay is listed, the
  bot still applies, after jobs with known pay (`applyIfSalaryUnlisted`). Update the exchange rates under `usdPer` now and then.
- To allow one job despite its pay, add its link to `approvedJobs` in your profile.
- Jobs that ask for more than `maxOfficeDays` office days a week are skipped.
- Privacy notices and "my information is true" statements are accepted only if `acceptPrivacyNotices` and
  `certifyTruthful` are on in your profile. Arbitration is always left to you.
