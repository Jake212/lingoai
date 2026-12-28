# Job bot

Finds jobs that fit, picks the best resume, fills in the application and emails you a daily report.
It stops at 7 applications a day and won't apply to the same company and title again within 30 days.

## What it covers

| Source | What the bot does |
|---|---|
| Company boards on Greenhouse (list in `config.json`) | Finds jobs and applies |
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
- `private/.env`: email settings. For Gmail, use an app password, not your normal one:

      JOBBOT_SMTP_USER=you@gmail.com
      JOBBOT_SMTP_PASS=your-app-password

## Run

    npm run preview            # submits nothing
    npm run apply              # really applies
    npm run apply -- --show    # really applies, with the browser visible

To run daily at 9:10 on a Mac or Linux, add this with `crontab -e` (use the path `which node` prints).
The computer must be awake at that time.

    10 9 * * * cd /path/to/jobbot && /path/to/node bot.js --submit

On Windows, use Task Scheduler to run `node bot.js --submit` in this folder.

## Saved answers

A job is a snag if any required question has no answer. The report lists each question.
Add answers to `customAnswers` in `profile.json`. `question` is a case-insensitive pattern, and
`company` (optional) limits an answer to one employer:

    { "question": "how did you hear", "answer": "Company website" }
    { "company": "Figma", "question": "^why do you want", "answer": "..." }

For dropdowns, `answer` must match the start of the option. Patterns apply to every matching question,
so keep them specific, especially for legal agreements and certifications.

## Rules it follows

- US work authorization answers are used only for US jobs. Other countries become snags.
- Gender, veteran status and similar questions get "decline to answer".
- CAPTCHAs and emailed codes are left to you.
- If a submission can't be confirmed, it counts toward both limits, so it is never sent twice.
- Pay must start at $130,000 a year or $70 an hour. Jobs in other currencies are listed but not applied
  to until you add a rate under `usdPer` in `config.json`.
