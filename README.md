# Decision Log

A private decision journal that runs on your iPhone, with Google Gemini as a coach.

You record a decision **before** you know how it turns out: what you chose, why, what must be true, and what success looks like. Then you **lock** it. The server stamps the time, and from then on the record can't be edited, not even by you. On the review date you write what actually happened. The coach then sorts the result into one of four boxes (Earned, Bad Luck, Lucky, Lesson), so you learn from your process and not just your luck, and it keeps one rule from each review on your Wisdom tab.

How it's built, the goal behind it, and where everything lives: [ARCHITECTURE.md](ARCHITECTURE.md).

There's also an **Ask** tab for any question to Gemini, which can optionally draw on your past decisions.

It runs entirely on Cloudflare's free tier: a Worker, its static files, and a D1 database. There's nothing to run on your laptop, no App Store, and no certificates. You open a web address in Safari and add it to your Home Screen.

---

## Before you start

You need:

- **A Cloudflare account** (free): https://dash.cloudflare.com/sign-up
- **A Gemini API key** from Google AI Studio: https://aistudio.google.com/apikey
- **For Option A:** a GitHub account. **For Option B:** a Windows PC with Node.js 22.19 or newer (the current LTS, https://nodejs.org). Cloudflare's `wrangler` tool refuses older versions.

### Privacy: turn on Cloud Billing for your Gemini key

Google treats the two Gemini API tiers differently:

- **Unpaid (free) tier:** Google may use what you send to improve its products, and human reviewers may read it. Google's own terms say not to send sensitive or personal information on this tier.
- **Paid tier:** your prompts and answers aren't used to improve Google's products.

A decision journal is personal, so **link your AI Studio project to a Google Cloud billing account** (AI Studio → your key → *Set up billing*). Light personal use costs very little. Check the current prices and terms on Google's pages; they change.

The app has two more privacy controls:

- **Keep private** on any decision. That decision is never sent to Gemini: not for coaching, not for the audit, not for finding similar decisions, not as Ask context. The server enforces this; it isn't just a hidden button.
- **Use Gemini** off (Settings). Nothing is sent to Google from anywhere in the app.

### Pick two things now

1. **A random Worker name.** It becomes your web address (`https://<name>.<your-subdomain>.workers.dev`). Don't use "decision-log" or your own name. Use something like `dl-k7q2xm9f` so nobody stumbles on it. The app also tells search engines not to index it.
2. **A strong passphrase: at least 16 characters.** Five or six random words is easy to type on a phone and hard to guess, for example `copper-lantern-brisk-oatmeal-harbor`. The app refuses to start with anything shorter, and it slows down repeated wrong guesses. There's no "forgot passphrase": if you lose it, you set a new one as a secret (step 5 below), and your data stays.

---

## Option A: browser only (GitHub + Cloudflare dashboard)

No installs. About 15 minutes.

1. **Put the code on GitHub.** Create a new **private** repository. Unzip `decision-log-v2.zip` on your computer, then in the repository choose **Add file → Upload files** and drag in everything from inside the `decision-log` folder (keep the folder structure). Commit. Check that `.npmrc` appears in the repository's file list: the build needs it. If it's missing, use **Add file → Create new file**, name it `.npmrc`, and paste in the contents from the zip.

2. **Create the database.** Cloudflare dashboard → **Storage & databases → D1 → Create database**. Name it `decision-log`. Copy its **Database ID**.

3. **Edit `wrangler.jsonc` on GitHub** (open it, click the pencil):
   - `"name": "decision-log"` → your random name, e.g. `"name": "dl-k7q2xm9f"`.
   - `"database_id": "PASTE-YOUR-D1-DATABASE-ID-HERE"` → the ID you copied.
   - Commit.

4. **Connect the repository to Cloudflare.** Dashboard → **Workers & Pages → Create → Import a repository** → pick your repository.
   - Project name: the same random name as in `wrangler.jsonc`.
   - **Deploy command:** `npm run deploy`. This sets up the database tables, then deploys.
   - Leave the build command empty. Save and deploy.

   If the deploy log shows an authorization error on the `d1 migrations apply` step, the build's API token isn't allowed to change D1. Fix the token rather than skipping migrations: in **Workers & Pages → your Worker → Settings → Build**, edit the build's API token and add the **D1: Edit** permission, then retry the deploy. (Running the SQL by hand in the D1 Console instead would also work once, but then every future update's migration files, such as `0002_…` and `0003_…`, would have to be pasted by hand too, in order, or the app breaks.)

5. **Add the two secrets.** Your Worker → **Settings → Variables and Secrets → Add**, type **Secret**:
   - `APP_PASSPHRASE`: your passphrase.
   - `GEMINI_API_KEY`: your Gemini key.

6. **Open the app** at the address shown on the Worker's page (`https://dl-k7q2xm9f.<subdomain>.workers.dev`). Then do the iPhone checklist below.

Later updates: commit to GitHub and Cloudflare deploys again, applying any new database migrations first.

## Option B: Windows PowerShell + Node

1. Unzip `decision-log-v2.zip`, open **PowerShell** in the `decision-log` folder, and install:
   ```powershell
   npm install
   npx wrangler login
   ```
2. Create the database and copy the `database_id` it prints:
   ```powershell
   npx wrangler d1 create decision-log
   ```
3. Open `wrangler.jsonc` in Notepad. Set `"name"` to your random name and paste the `database_id`.
4. Optional: check your Gemini key and model names before deploying:
   ```powershell
   $env:GEMINI_API_KEY="paste-your-key"; node scripts/check-gemini.mjs
   ```
5. Deploy (this applies the database migrations first), then add the secrets. Each `secret put` asks you to type the value:
   ```powershell
   npm run deploy
   npx wrangler secret put APP_PASSPHRASE
   npx wrangler secret put GEMINI_API_KEY
   ```
6. Open the address that `npm run deploy` printed, then do the iPhone checklist.

To update later: `npm run deploy` again.

---

## On your iPhone: a 2-minute checklist

1. Open your Worker's address in **Safari** and unlock it with your passphrase.
2. Tap **Share → Add to Home Screen**. From now on, open it from the icon: it runs full-screen and stays signed in for 180 days.
3. **Wisdom → ⚙ Settings → Models → Test Gemini & list models.** Every row should show ✓. If a model has ✗, copy a name from the list into that box and tap **Save models**.
4. **Log → + → Quick Dump.** Type a real decision you're making in a sentence or two (the keyboard's microphone works for dictation) and tap **Turn into a draft**. Check the three steps; the coach's suggestions are only a starting point.
5. Test offline: turn on **Airplane Mode**, open the app from the Home Screen, change a word in the draft. You should see "saved on this phone only". Turn Airplane Mode off and the change syncs.
6. When the draft says **7 of 7 done**, lock it. Or, if it was only a test, tap **Delete draft**. Only drafts can be deleted; locked decisions are permanent.

---

## How the app is organised

| Tab | What it's for |
|---|---|
| **Log** | Your decisions, grouped by what they need: *Ready to review*, *Drafts*, *Locked*, *Reviewed*. Tap **+** to start one. |
| **Ask** | Chat with Gemini. Choose Fast, Balanced or Deep. Turn on **Use my decisions** to include your rules and related past decisions (never private ones). |
| **Wisdom** | One rule from every completed review, plus your luck-vs-process tally. **⚙** opens Settings: coach on/off, models, backup and restore, sign out. |

**Hat, haircut or tattoo?** The coach's quick sizing, after James Clear: a *hat* is reversible in days, a *haircut* plays out over months, a *tattoo* is permanent. Tattoo decisions get the Deep model when you ask to be challenged.

**Backups.** Settings → **Download backup (JSON)** saves every decision, chat and setting. **Restore** only adds what's missing and never overwrites anything already there. Cloudflare also keeps 7 days of database history (D1 Time Travel). Download a backup now and then anyway.

## Limits and costs

All of it fits Cloudflare's free plan for one person: 100,000 requests a day, and for D1 5 million rows read and 100,000 written per day, with 500 MB per database. Gemini costs depend on Google's current prices and your use. Turn the coach off in Settings if you want zero Gemini usage.

## Security notes

- The passphrase is checked in constant time. Every sign-in attempt is counted before it's checked, so parallel guesses can't slip past the limits. A network gets 10 attempts per 15 minutes. After 100 failures in an hour, networks that have already failed are paused, but a network on its first attempt (your phone, usually) can still sign in.
- The example passphrases in this README and in `.dev.vars.example` are refused, even if you set one as the secret.
- **Changing the passphrase signs out every device.** Do this if a phone is lost: set a new `APP_PASSPHRASE` secret. (After updating to this version, you'll be asked to sign in once more for the same reason.)
- Your session lives in an `HttpOnly`, `Secure`, `SameSite=Strict` cookie. Nothing secret ever goes in a URL.
- The pages use a strict Content Security Policy: no inline scripts, nothing loaded from other sites.
- Locked decisions are protected by database triggers. Even someone with your passphrase can't change a locked record or delete it.
- `GEMINI_BASE_URL` exists only for local testing with the fake Gemini. Never set it on your deployed Worker.

## Troubleshooting

- **"The server's APP_PASSPHRASE secret is missing or shorter than 16 characters" on sign-in.** Add or replace that secret (step 5 in Option A, or `npx wrangler secret put APP_PASSPHRASE`). The same fix applies if it says the passphrase is an example from the README.
- **"This draft changed somewhere else".** You edited the same draft on two devices (or in two tabs) while one was offline. Choose which version to keep; nothing is overwritten without asking.
- **"Too many wrong passphrases".** Wait 15 minutes.
- **Coach errors.** Use **Test Gemini & list models**. "Not offered to your key" means the model name changed; pick a current one. A rate-limit message means wait a minute. Messages about billing mean the paid tier isn't active on the key's project.
- **Nothing happens after an update on the phone.** Close the app fully and reopen it. It always checks for the newest version when it's online.

---

## For developers

```bash
npm install
npm run check                       # TypeScript (app + tests) + Vitest (Workers runtime, local D1, fake Gemini) + ReDoS check
./scripts/dev-fresh.sh              # empty local DB + fake Gemini on :8788 + wrangler dev on :8787
python3 scripts/ui_check.py         # Playwright at 390x844, light + dark: full flow, offline, conflicts, double taps
python3 scripts/viewport_check.py   # every screen at 375, 390, 430 and 1280 px wide, light + dark (run after ui_check)
npx wrangler deploy --dry-run       # bundle check
```

- `src/`: the Worker. `router.ts` handles routes and auth. The other files cover decisions, coach (prompts, `PROMPT_VERSION`), chat (streaming, saved with `waitUntil`), Gemini (the single gate that blocks private, AI-off and no-key requests), export/import, settings, and check-gemini.
- `migrations/`: the D1 schema and the triggers that make a locked Phase 1 immutable.
- `public/`: the web app. Plain ES modules, no build step, plus a service worker for offline use.
- `tasks.json` and `PROGRESS.md`: how this was built, task by task, with evidence.
- For local development, copy `.dev.vars.example` to `.dev.vars` and set your own passphrase. The local test rig (`dev-fresh.sh`, `ui_check.py`) uses its own test passphrase instead (`LOCAL_PASSPHRASE`).
- `audit/` (not in the zip): the QA, red-team, performance and design audit, with every finding's status in `audit/findings.json`.
