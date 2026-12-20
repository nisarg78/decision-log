# Real-user UX audit (`real-user-ux`)

**What I ran.** Drove the real app as an impatient first-time user. The setup was a fresh local server (`DEV_PORT=8705 FAKE_PORT=8715 ./scripts/dev-fresh.sh`, empty D1, fake Gemini) and a persistent Python Playwright session (Chrome, 390×844, `is_mobile`, `has_touch`, America/Toronto). The driver is `/tmp/ux/driver.py`. 107 screenshots are in `audit/ux/shots/`, and I opened each one at full size with the Read tool. Method: the **agentic-council:journey-mapping** skill (persona, entry points, happy path, alternate paths, error/edge paths, friction, delight), loaded with the Skill tool. Downloads were captured with `page.expect_download`. The exported JSON and Markdown were parsed and read (`/tmp/ux/dl/`). At the end I restarted the server with an empty DB and restored the backup into it, the way a new phone would. I read code only while writing the suggested fixes. The server and driver are stopped.

**What I could not run or confirm.** The fake Gemini answers in about 2 ms, so I couldn't watch the chat's "Thinking…" or streaming state. A Playwright route delay blocks the sync event loop, so it couldn't be used to slow the reply. The fake also accepts any model name, so I couldn't check what a real call does with a bogus override. See "Not confirmed".

**Persona.** Sam, a busy professional, opens the home-screen app on an iPhone between meetings. Sam wants to get a decision down in under a minute, trust that it's saved, and later see what the journal taught them. Sam is impatient and won't read help text.

## Journey map

| Step | Screen | User action | System response | Emotion | Notes / shot |
|---|---|---|---|---|---|
| 1 | Sign-in | Taps Unlock with the field empty | "That passphrase isn't right." in grey hint text | Confused | UX-10, `02-unlock-empty.png` |
| 2 | Sign-in | Enters a wrong passphrase | Same message; text re-selected | Neutral | `03-wrong-pass.png` |
| 3 | Log (empty) | Reads | Warm explanation and one CTA | Confident | `04-after-signin-log-empty.png` |
| 4 | Ask (empty) | Looks around | Tier switch and toggle, no examples; header is shorter | Unsure | UX-13, `05-ask-empty.png` |
| 5 | Wisdom (empty) | Reads | Explains how rules appear | Neutral | `06-wisdom-empty.png` |
| 6 | New → Quick Dump | Submits a short note | Grey error placed under the privacy box | Hesitant | UX-10, `09-quickdump-short.png` |
| 7 | Quick Dump | Submits a real note | Spinner "The coach is sorting your note…", then the draft | Delighted | `15-quickdump-loading-slow.png` |
| 8 | Draft | Reads | A toast covers "Add option" | Mild annoyance | UX-12, `10-quickdump-loading.png` |
| 9 | Draft | Swipes / Back | Lands on an empty "New decision" form | Confused ("did it save?") | UX-3, `16-browser-back-from-new-draft.png` |
| 10 | Write it myself | Empty title, then a 600-character title | Grey error; title silently cut to 200 | Hesitant | UX-10, UX-23 |
| 11 | Steps 1–3 | No chosen option, past date | "Still needed" list explains | Confident | `24-past-review-date.png` |
| 12 | Step 1 | Pastes a very long statement | "Not saved to the server: decision_statement is too long…" | Anxious | UX-8, `26b-too-long-statement-msg.png` |
| 13 | Step 3 | Locks | Blocked: "Try again in a moment" | Frustrated (retrying won't help) | UX-8, `30-lock-attempt-too-long.png` |
| 14 | Draft | Toggles Keep private | Coach hides with clear copy and a toast | Reassured | `32-after-private.png` |
| 15 | Lock sheet | Locks | Clear sheet; locked view with "It's on the record" | Satisfied | `29-lock-click-1.png`, `33-after-lock.png` |
| 16 | Log | Checks it | Shows "Locked Dec 20"; detail says Dec 19, 9:22 PM | Distrust | UX-1, `35-log-after-lock.png` |
| 17 | Locked | Back / edit | Back goes to the New form; no inputs; API returns 409 | Fine | UX-3 |
| 18 | Review it now | Writes, leaves, comes back, reloads | Reflection kept | Reassured | `40-reopen-review.png` |
| 19 | Log | Sees the item | "Review due since Jun 19, 2027" (a future date) | Confused | UX-11, `39-log-with-review-in-progress.png` |
| 20 | Complete | Confirms | Audit grid, rule, "Saved to your Wisdom tab." | Delighted | `43-after-complete.png` |
| 21 | Ask | Starts a chat | Answer appears, but no back arrow or "+" on the new thread | Stuck ("how do I start another?") | UX-4, `51-ask-answer.png` |
| 22 | Ask | Sends a follow-up | Question hidden behind the composer; answer below the fold | Annoyed | UX-5, `63-ask-after-send-viewport.png` |
| 23 | Ask | Reopens an old thread | Tier and toggle remembered; opens at the top | OK | UX-14, `58b-ask-reopen-thread2-full.png` |
| 24 | Wisdom | Taps filters and tiles | Chip filter works; tiles are dead | Mild confusion | UX-17 |
| 25 | Settings | Test, override, save, clear | Scroll jumps to top, Models collapses; Test ignores typed value | Distrust | UX-6, UX-7 |
| 26 | Settings | Turns off Use Gemini, leaves | Change silently discarded; Gemini still on | Betrayed (privacy) | UX-2, `95-gemini-off-unsaved.png` |
| 27 | Export / Restore | JSON + MD, restore | Files valid; restore on an empty DB works | Reassured | UX-18, UX-19, `106-restore-fresh-result.png` |
| 28 | Sign out | With and without an unsynced draft | Warns "1 draft change … will be lost" | Reassured | `80-signout-unsynced.png` |

```
[Home-screen icon] → [Sign-in] → [Log] ─+→ [New: Quick Dump | Write it myself] → [Draft step 1→2→3] → [Lock sheet] → [Locked]
[Deep link #/d/..] → [Sign-in] → [Log] (link lost, UX-20)                                         ↓
                                  ├→ [Ask list] → [Thread] (no back/new on a fresh thread, UX-4)    [Review it now] → [Reflect] → [Complete] → [Audit] → [Wisdom]
                                  └→ [Wisdom] → (gear) [Settings] → Export / Restore / Sign out
Error paths: too-long text → "Not saved…" → lock blocked (UX-8); network blip → stuck local (UX-9); Back → empty New form or "Something went wrong" (UX-3)
```

**Delight that already works:** the Quick Dump spinner copy, the "Still needed" checklists, the lock and complete bottom sheets with clear consequences, the early-review warning ("Reviewing too soon can make a good decision look bad"), the offline banner and per-draft "Not synced yet" tag, the sign-out unsynced warning, and the audit 2×2 grid.

## Findings (most severe first)

There are no P0s: I found no data loss or fully broken flow. Locking is protected even when the save failed (`30-lock-attempt-too-long.png`).

### UX-1 · P1 · Log, Wisdom and export show the UTC date, not the user's date
- **file:line** `public/js/log.js:33` (also `log.js:38`, `public/js/wisdom.js:46`, `src/export.ts:416,421`)
- **repro** Lock a decision after 7 PM in Toronto. The Log shows "Locked Dec 20, 2026", but the detail page says "Locked Dec 19, 2026, 9:22 PM". Reviewed items and Wisdom rules show "Dec 20" too, and the export file is named `decision-log-2026-12-20.json` on Dec 19 local time. Shots: `35-log-after-lock.png` vs `33-after-lock.png`, `46-log-after-complete.png`, `47-wisdom-one-rule.png`.
- **fix** Don't `slice(0,10)` an ISO timestamp. Format `new Date(iso)` with the local `dayFmt` (add `fmtDayOfInstant(iso)` in `util.js`). For the filename, use the client's local date, or let the server read a `tz` query parameter.
- **evidence** API `locked_at: "2026-12-20T02:22:36Z"`; browser TZ `America/Toronto`; Log text "Locked Dec 20, 2026".

### UX-2 · P1 · The "Use Gemini" off switch isn't applied until a separate Save, and leaving discards it silently
- **file:line** `public/js/wisdom.js:74` (save handler at `wisdom.js:122-136`)
- **repro** Settings → untick "Use Gemini" (copy: "Off means nothing is sent to Google, from any screen.") → tap the Ask tab. Ask still says "Gemini sees only this chat" and works. `GET /api/settings` still returns `ai_enabled: true`, and the box is ticked again on return. Shot: `95-gemini-off-unsaved.png`.
- **fix** Save privacy toggles as soon as they change, with a toast like "Gemini is off". Or at least warn about unsaved changes when leaving Settings. Keep the explicit Save only for the model text fields.
- **evidence** Output after leaving: `True` (ai_enabled) and `checkbox now: True`. Users trust this kill switch; this is the main privacy-relevant friction I found.

### UX-3 · P1 · Back navigation is surprising: the empty New form, stepping through tabs, and dead "Something went wrong"
- **file:line** `public/js/main.js:60` (`backLink` uses `href`, so it pushes), `main.js:17-19` (`app.go` pushes), `public/js/log.js:147,160,173,177`, `public/js/decision.js:533`
- **repro** (a) Quick Dump → draft opens → browser Back (iPhone swipe) lands on an empty "New decision" form (`16-browser-back-from-new-draft.png`; also after locking, `34-back-after-lock.png`). (b) The in-app back arrow adds history entries, so Back from Log goes forward into the draft again (`history.length` grew to 10). (c) On a reviewed decision, Original/Reflect/Audit each add history entries; four Backs walked reflect → audit → detail → Log → reflect. (d) Delete a draft, then press Back: "Something went wrong / No decision with that id." with an unstyled blue link (`92-back-to-deleted.png`).
- **fix** Use `history.replaceState`/`location.replace` when `/new` becomes `/d/:id` and for review tab switches. Make the top-bar back arrow call `history.back()` when the previous entry is in the app, otherwise `replace('#/')`. For a 404 decision, show "This draft was deleted" and send the user to the Log with a toast.
- **evidence** URLs printed after each `go_back()` in the session log (back1 `#/new`, etc.).

### UX-4 · P1 · A freshly started chat has no back arrow and no "New chat" button
- **file:line** `public/js/ask.js:28-33` and `ask.js:104` (`replaceState` without re-rendering the top bar)
- **repro** Ask → type → Send. The header still says "Ask", with no ← and no +. The only way to another chat is to guess and tap the Ask tab. After reopening the same thread from "Recent chats", the header has ← and +. Shots: `51-ask-answer.png`, `56-ask-thread2-followup.png` vs `58b-ask-reopen-thread2-full.png`.
- **fix** After creating the thread, update the top bar (title, `backLink("#/ask")`, "+" link) the same way `renderAsk(thread)` does.
- **evidence** DOM buttons in a new thread: `Fast | Balanced | Deep | Use my decisions | Send` (no back or new chat).

### UX-5 · P1 · After sending, the question hides behind the sticky composer and the answer stays below the fold
- **file:line** `public/js/ask.js:109` and `ask.js:133` (only the placeholder is scrolled, with `block:"end"` under a fixed composer; nothing scrolls after paint)
- **repro** In a thread with a few messages, scroll to the top and send. 2 s later the new question's top is at y=725, behind the composer, and the answer is fully off screen (`scrollY 496`, `scrollHeight 1705`). Shot: `63-ask-after-send-viewport.png`.
- **fix** Scroll the user bubble to `block:"start"`, or add `scroll-margin-bottom` equal to the composer height. Keep the view pinned to the bottom while the stream paints, unless the user scrolls up.
- **evidence** Measured `{'sy': 496, 'sh': 1705, 'msgTop': 725.4}` at 100, 300, 800 and 2000 ms.

### UX-6 · P1 · "Test Gemini" tests the saved models, not what the user just typed, and Save accepts any name
- **file:line** `public/js/wisdom.js:161-165` (POST without the field values); `wisdom.js:122-136`
- **repro** Settings → Models → type `typed-but-unsaved-model` in Fast → tap Test. It shows "Gemini works with these models. ✓ Fast gemini-3.5-flash-lite". Separately, save `gemini-does-not-exist`: "Coach settings saved." with no warning; only a later Test shows ✗. The help text says "check them with the test button", which suggests testing before saving. Shots: `67-test-gemini-result.png`, `72-bogus-override-saved.png`.
- **fix** Send the unsaved field values to check-gemini (for example `{models:{fast:"…"}}`) and mark each field ✓/✗ inline. Make "Tap one to copy" fill the focused field instead of copying.
- **evidence** Printed outputs in the session log ("Gemini works…" with the old model while the field held the typed name).

### UX-7 · P1 · Saving coach settings re-renders the page: scroll jumps to the top and Models collapses
- **file:line** `public/js/wisdom.js:136` (`renderSettings()`), which calls `frame()` → `main.js:45` `scrollTo(0,0)`
- **repro** Open Models, scroll down, set the Deep override, tap Save. The page jumps to the top, the Models fold is closed, and the toast covers "Restore from a backup…". The user can't see that the override took effect without reopening it. Shots: `69-save-settings-click.png`, `70-after-save-override.png`.
- **fix** Update the "Now: …" hints in place instead of re-rendering, or keep the `<details open>` state and scroll position.
- **evidence** `scrollY 0` after save; "Tattoo-sized…" hint missing from the DOM until Models is reopened.

### UX-8 · P1 · Overlong text: internal field name in the error, no counter, misleading "Try again in a moment", stuck "Saving…"
- **file:line** `public/js/decision.js:154` (message), `decision.js:217` (no `maxlength`), `decision.js:161` and `decision.js:282` (status), `decision.js:452` (lock error)
- **repro** Step 1 → paste 56,000 characters into "What are you deciding?" → "Not saved to the server: decision_statement is too long (max 5000 characters)." in grey (`26b-too-long-statement-msg.png`). Switch to step 3: the status now says "Saving…" indefinitely (`27-lock-section-with-unsaved.png`, `28-status-after-wait.png`). The Lock button is enabled; tapping it gives the error toast "Your latest changes aren't on the server yet. Try again in a moment." (`30-lock-attempt-too-long.png`). Retrying can never work, and the user is on a different step from the bad field.
- **fix** Map field keys to labels ("What are you deciding?"). Add `maxlength` plus a live counter near the limit (for example "4,812 / 5,000"). Keep the failed state across step switches. On lock, say which field is too long and jump to it.
- **evidence** Network 400; status texts captured in the session log. The guard did prevent locking stale server data, which is good.

### UX-9 · P1 · After a brief network failure while online, the edit stays on the phone and the status claims you're offline
- **file:line** `public/js/decision.js:141-155` (no retry when `e.offline` but `navigator.onLine` is true)
- **repro** Draft open and online. Make one `PUT /draft` fail (aborted), then restore the network. 15 s later the status still reads "Saved on this phone only. It syncs when you're back online." There's no offline banner and `navigator.onLine` is true; the localStorage draft key is still present. It only syncs after another keystroke or a reload. Shot: `82-unsynced-while-online.png`.
- **fix** On failure, schedule a backoff retry (for example 2 s, 5 s, 15 s) and retry on `visibilitychange`/`focus`. Word it as "Couldn't reach the server — retrying…" when the device reports online.
- **evidence** Output `["Saved on this phone only…"]`, `LS: ['dl:draft:9463…']`, `navigator.onLine: True banner: False`; recovered only after the next edit (`['Saved'] []`).

### UX-10 · P1 · Form errors look like hints, sit far from the field, and don't move focus
- **file:line** `public/js/log.js:121,142,152`, `public/js/main.js:73,79-90`, `public/css/app.css:146`
- **repro** New → Write it myself → Start the draft with an empty title. "Give the decision a short title." appears in grey `.hint` text under the Keep private box, focus stays on the button, and the field has no `aria-invalid` (`19-start-draft-empty-title.png`). The same happens for Quick Dump "Say a little more first…" (`09-quickdump-short.png`). Sign-in with an empty field says "That passphrase isn't right." (`02-unlock-empty.png`).
- **fix** Use an error style (danger colour plus an icon), place the message under the offending field, set `aria-invalid` and `aria-describedby`, and focus the field. On sign-in, check for an empty passphrase on the client: "Enter your passphrase."
- **evidence** The computed colour of `#signin-error` is `rgb(78,93,114)`, the same as the hints; `aria-invalid: None`.

### UX-11 · P1 · An early review shows "Review due since Jun 19, 2027"
- **file:line** `public/js/log.js:36`
- **repro** Locked decision → Review it now → Start the review → back to the Log. Under "Ready to review" it says "Review due since Jun 19, 2027", a date six months away written in the past tense. There's also no hint that a half-written reflection is waiting. Shot: `39-log-with-review-in-progress.png`.
- **fix** If `review_date` is in the future, show "Reviewing early · reflection in progress" (check `store` for the local reflection).
- **evidence** Screenshot text.

### UX-12 · P2 · Toasts cover controls on screens without a tab bar
- **file:line** `public/css/app.css:363-366` (always offset by `--tabbar-h`)
- **repro** After Quick Dump, the toast "The coach filled in what it could…" covers "Add option" (`10-quickdump-loading.png`). The private toast covers "Delete draft" (`32-after-private.png`) and the settings toast covers "Restore from a backup…" (`69-save-settings-click.png`). Toasts last about 2.6 s, which is short for the two-line ones.
- **fix** On `.no-tabs` screens, put toasts at the bottom safe area. Scale the duration with text length (for example 4–6 s for two lines) and allow tap to dismiss.
- **evidence** Shots listed; measured 2.6 s.

### UX-13 · P2 · The Ask header is shorter than the other tabs, so the title jumps when switching tabs
- **file:line** `public/css/app.css:69` (`.topbar` has no min-height); `public/js/ask.js:28-33`
- **repro** Log → Ask → Wisdom. The header is 32 px on Ask and about 52 px on Log and Wisdom, and the "Ask" title sits clipped at the top. Shots: `05-ask-empty.png` vs `04-after-signin-log-empty.png`.
- **fix** `.topbar { min-height: calc(var(--tap) + …) }`.
- **evidence** `getBoundingClientRect().height = 31.8`.

### UX-14 · P2 · Reopening a chat starts at the top, not at the latest message
- **file:line** `public/js/ask.js:28` (frame → `scrollTo(0,0)`)
- **repro** Ask → Recent chats → open a thread with 4 or more exchanges: `scrollY 0`. Shot: `58b-ask-reopen-thread2-full.png`.
- **fix** After rendering the messages, scroll the last one into view.
- **evidence** `scroll [0, 957]`.

### UX-15 · P2 · Jargon and internals leak into the UI
- **file:line** `public/js/decision.js:267` and `decision.js:395`
- **repro** "Size it up: hat, haircut or tattoo?" means nothing on a first visit, and the "Haircut" chip later appears in the Log. "No similar reviewed decisions yet (embedding)." Model IDs appear under every chat answer. The step tab is called "Judging". Shots: `11-quickdump-result.png`, `89-coach-all.png`, `91-after-delete.png`.
- **fix** Use "How reversible is this?" with a one-line legend (hat = undo in a day, haircut = months, tattoo = permanent). Drop `(${r.method})`. Show the tier name (Fast/Balanced/Deep) instead of the model ID. Rename "Judging" to "Success".
- **evidence** Screenshots.

### UX-16 · P2 · Quick Dump with "Keep private" ticked still promises the coach will sort the note
- **file:line** `public/js/log.js:117-122` (copy and button stay the same); `log.js:159`
- **repro** Tick Keep private on Quick Dump → "Turn into a draft". The note is pasted verbatim into the title (cut at 200 characters) and the statement, and a toast appears afterwards. The screen beforehand still said "The coach sorts it into a draft you can fix." Shots: `86-quickdump-private-checked.png`, `87-quickdump-private-result.png`.
- **fix** When private is ticked, change the helper and button ("Private: the coach won't read this. Start the draft") or switch to "Write it myself".
- **evidence** Toast `Private: your note stays here. Fill in the fields yourself.` appears only after submit.

### UX-17 · P2 · Wisdom stat tiles look tappable but do nothing
- **file:line** `public/js/wisdom.js:37`; `public/css/app.css:294`
- **repro** Wisdom → tap "0 Bad Luck". Nothing happens; only the category chips filter. Shot: `49-wisdom-tile-tap.png`.
- **fix** Make the tiles filter buttons (`aria-pressed`), or remove the card border.
- **evidence** The tiles are `<div>`s with no handler; the URL and list are unchanged.

### UX-18 · P2 · The Markdown export leaks enums and UTC timestamps and drops the user's original note
- **file:line** `src/export.ts:97-105,144`
- **repro** Download as text (Markdown). It contains `earned_win (process sound, outcome good)` (the UI says "Earned"), `Locked: 2026-12-20T02:22:36Z`, and `Exported 2026-12-20T02:28:34Z`. The Quick Dump "original note" (`description`) and a draft's planned review date are missing, though both are in the JSON. File: `/tmp/ux/dl/decision-log-2026-12-20.md`.
- **fix** Use the quadrant labels, human local dates, an "Original note" section, and the planned review date for drafts.
- **evidence** The file contents (`grep` found only one "Review date", on the locked decision).

### UX-19 · P2 · Restore summary is vague and its counts don't add up
- **file:line** `public/js/wisdom.js:238`
- **repro** Restore the same backup you just downloaded: "Added 0 decisions, 0 chats and 0 messages. 5 items were skipped, mostly because they're already here." The backup held 5 decisions, 2 chats and 12 messages. Shot: `78-restore-result.png`.
- **fix** Say "Everything in this backup is already here (5 decisions, 2 chats)." and list any skips that aren't duplicates.
- **evidence** Screenshot plus the JSON counts.

### UX-20 · P2 · Signing in from a deep link drops the destination
- **file:line** `public/js/main.js:88`
- **repro** Signed out → open `#/d/<id>/audit` → sign in → lands on the Log.
- **fix** Remember `location.hash` before showing sign-in and `app.go(saved)` afterwards.
- **evidence** `after signin from deep link: http://127.0.0.1:8705/#/`.

### UX-21 · P2 · Returning to the Log loses the scroll position
- **file:line** `public/js/main.js:45`
- **repro** Scroll the Log (to y=130), open a decision, go back (in-app or browser): `scrollY 0`. This gets worse as the log grows. Shots: `102-log-scrolled.png`, `103-log-after-back-scroll.png`.
- **fix** Store the scrollY per route and restore it on return to `#/`.
- **evidence** Printed `after in-app back scrollY 0`, `after browser back scrollY 0`.

### UX-22 · P2 · Disabled states look enabled; the "coach off" state contradicts itself
- **file:line** `public/js/decision.js:530`; `public/js/ask.js:28-60`
- **repro** On a review in progress, the disabled "Audit" tab looks like "Original", with no hint why (`93-review-tabs-audit-disabled.png`). With Gemini off, the Ask composer is disabled but looks normal, "Gemini sees only this chat." still shows next to "The coach is turned off in Settings.", and there's no link to Settings (`97-ask-gemini-off-saved.png`).
- **fix** Dim disabled controls (opacity, cursor) and add `title`/hint text ("Available after you complete the review"). Link "Settings" and hide the tier controls when the coach is off.
- **evidence** `send disabled: True ta disabled: True` while visually unchanged.

### UX-23 · P2 · Silent truncation and odd prefill on "Write it myself"
- **file:line** `public/js/decision.js:212`; `public/js/log.js:140-147`
- **repro** A pasted 600-character title is silently cut to 200 (`maxlength`). The optional "Context" text is copied into "What are you deciding?" (the statement), though it's background, not the decision (`101-context-under-original-note.png`).
- **fix** Show a counter at the limit. Keep Context only under "Your original note", or label it "Starts your description".
- **evidence** `maxlength 200 len 200`; screenshot.

### UX-24 · P2 · Settings is hidden behind a gear on Wisdom only
- **file:line** `public/js/wisdom.js:64`
- **repro** From Log or Ask there's no visible way to reach Settings, export, or sign out. Settings highlights the Wisdom tab. On a new phone, the empty Log offers no "Restore from a backup" path (`04-after-signin-log-empty.png`, `64-settings.png`).
- **fix** Add the gear to every tab's top bar, and add "Restoring from a backup?" to the Log empty state.
- **evidence** Screenshots.

### UX-25 · P2 · "Still needed" items aren't links, and a past review date isn't flagged at the field
- **file:line** `public/js/decision.js:290`
- **repro** Step 3 with the date 01/01/2025: only the bottom list says "Pick a review date in the future."; the field looks valid. The Decision tab's missing choice has to be found by hand (`24-past-review-date.png`).
- **fix** Make each item a button that switches step and focuses the field, and mark the date field invalid.
- **evidence** Screenshot.

### UX-26 · P2 · Reflection accepts one-character answers
- **file:line** `public/js/decision.js:512-520`
- **repro** Reflect with "ok" / "no" / "x". All checks pass and Complete is enabled (`38-review-short-answers.png`), even though Quick Dump requires 10 or more characters. The audit then has nothing to work with.
- **fix** Use a soft minimum (for example 20 characters for "What actually happened?") with a nudge, keeping "nothing" allowed for "What did you miss?".
- **evidence** `complete disabled False`.

### UX-27 · P2 · The sign-out warning about an unsynced change gives no way to fix it
- **file:line** `public/js/wisdom.js:149`
- **repro** Unsynced draft → Sign out. The sheet says "1 draft change hasn't synced yet and will be lost." but offers no "Sync now" and doesn't say which draft (`80-signout-unsynced.png`).
- **fix** Add a "Sync now" button (calls `syncDrafts`) and name the draft.
- **evidence** Screenshot.

## Not confirmed
- **Chat pending/streaming state.** The fake Gemini replies in about 2 ms, and a sync Playwright route delay blocks the event loop, so I never saw the "Thinking…" placeholder on screen. From the code (`ask.js:130-133`) it is added only after the response headers arrive and is scrolled under the composer.
- **Behaviour of a bogus model override in real calls.** The fake accepts any model; Quick Dump still worked (`73-quickdump-bad-model.png`).
- **Duration of long error toasts.** I measured only the short "Coach settings saved." toast (2.6 s).

## Passed checks
- A wrong passphrase gives a clear message, and the field is re-selected for retyping.
- Empty states for Log and Wisdom explain the value and next step; the Log has a single clear CTA.
- Quick Dump shows a disabled spinner button, "The coach is sorting your note…" (`15-quickdump-loading-slow.png`).
- The lock confirmation sheet states the review date. Locked decisions render read-only (0 inputs), and `PUT /draft` returns 409.
- Lock is refused while unsaved changes exist, so it never locks stale server data (`30-lock-attempt-too-long.png`).
- Keep private immediately hides coach actions with clear copy, and the Log shows a "Private" tag.
- The reflection survives leaving and returning, and a full reload (localStorage).
- Completing a review shows the audit grid and rule, and the rule appears in Wisdom and in the Log card.
- Ask remembers tier and "Use my decisions" per thread, and the toggle explains what gets sent.
- Test Gemini clearly flags a saved bad model: "✗ Fast gemini-does-not-exist isn't offered to your key."
- The offline banner and "Not synced yet" tag work, and sign-out warns about unsynced changes.
- The JSON export is valid (5 decisions, 2 threads, 12 messages, settings). Restoring into an empty DB brought everything back, and Log, Ask and Wisdom reflected it without a reload (`106-restore-fresh-result.png`, `107-log-after-restore.png`).
- Deleting a draft asks for confirmation ("It's gone for good") and shows a "Draft deleted." toast.
- After sign-out, localStorage is cleared and Back does not reveal data (`85-back-after-signout.png`).

```json
[
{"id":"UX-1","severity":"P1","title":"Log, Wisdom and export show UTC date instead of the user's local date","file":"public/js/log.js","line":33,"repro_steps":"Lock a decision after 7 PM Toronto; Log says 'Locked Dec 20, 2026' while detail says 'Locked Dec 19, 2026, 9:22 PM'; same for Reviewed, Wisdom rules (wisdom.js:46) and export filename (src/export.ts:416,421). Shots audit/ux/shots/35-log-after-lock.png vs 33-after-lock.png, 47-wisdom-one-rule.png","suggested_fix":"Format new Date(iso) with the local day formatter instead of iso.slice(0,10); name export files with the client's local date","evidence":"API locked_at 2026-12-20T02:22:36Z, browser TZ America/Toronto, Log text 'Locked Dec 20, 2026'"},
{"id":"UX-2","severity":"P1","title":"'Use Gemini' off switch is not applied until a separate Save; leaving silently discards it","file":"public/js/wisdom.js","line":74,"repro_steps":"Settings > untick Use Gemini > tap Ask tab; Ask still works and says 'Gemini sees only this chat'; GET /api/settings ai_enabled stays true; box is ticked again on return. Shot audit/ux/shots/95-gemini-off-unsaved.png","suggested_fix":"Persist privacy toggles immediately on change with a confirmation toast, or guard unsaved changes on navigation","evidence":"page.evaluate fetch('/api/settings').ai_enabled -> True; checkbox now: True"},
{"id":"UX-3","severity":"P1","title":"Back navigation lands on empty New form, walks through review tabs, and dead-ends on deleted drafts","file":"public/js/main.js","line":60,"repro_steps":"Quick Dump > draft opens > browser Back => empty 'New decision' form (16-browser-back-from-new-draft.png, 34-back-after-lock.png); in-app back arrow pushes history; Original/Reflect/Audit tabs push entries (decision.js:533); delete draft then Back => 'Something went wrong / No decision with that id.' (92-back-to-deleted.png)","suggested_fix":"replaceState for /new -> /d/:id (log.js:147,160,173,177) and tab switches; back arrow uses history.back() when the previous entry is in-app; friendly not-found that redirects to Log","evidence":"go_back() URLs: #/d/... -> #/new -> #/; tab back chain reflect->audit->detail->Log->reflect"},
{"id":"UX-4","severity":"P1","title":"Freshly started chat has no back arrow and no New chat button","file":"public/js/ask.js","line":104,"repro_steps":"Ask > type > Send: header stays 'Ask' with no back/+; after reopening from Recent chats the header has both. Shots 51-ask-answer.png, 56-ask-thread2-followup.png vs 58b-ask-reopen-thread2-full.png","suggested_fix":"After creating the thread, re-render the top bar (title, backLink('#/ask'), '+' link) as renderAsk(thread) does (ask.js:28-33)","evidence":"DOM buttons in new thread: Fast|Balanced|Deep|Use my decisions|Send"},
{"id":"UX-5","severity":"P1","title":"After sending, the question hides behind the sticky composer and the answer is below the fold","file":"public/js/ask.js","line":133,"repro_steps":"Open a thread with several messages, scroll to top, send 'Quick check: summarise in one line.'; shot 63-ask-after-send-viewport.png","suggested_fix":"Scroll the user bubble to block:'start' or add scroll-margin-bottom = composer height; keep pinned to bottom while streaming unless the user scrolls up","evidence":"{'sy':496,'sh':1705,'msgTop':725.4} at 100/300/800/2000 ms"},
{"id":"UX-6","severity":"P1","title":"Test Gemini checks saved models, not the typed value; Save accepts unknown model names silently","file":"public/js/wisdom.js","line":161,"repro_steps":"Settings > Models > type 'typed-but-unsaved-model' in Fast > Test => 'Gemini works… Fast gemini-3.5-flash-lite'. Save 'gemini-does-not-exist' => 'Coach settings saved.' with no warning. Shots 67-test-gemini-result.png, 72-bogus-override-saved.png","suggested_fix":"Send current field values to check-gemini and mark each field valid/invalid inline; make tapping a listed model fill the focused field","evidence":"Session output shows success with the old model while the field held the typed name"},
{"id":"UX-7","severity":"P1","title":"Saving coach settings re-renders: scroll jumps to top and Models section collapses","file":"public/js/wisdom.js","line":136,"repro_steps":"Settings > open Models > set Deep override > Save coach settings; page jumps to top, Models closed, toast covers Restore. Shots 69-save-settings-click.png, 70-after-save-override.png","suggested_fix":"Update 'Now:' hints in place, or preserve <details open> and scroll position instead of calling renderSettings()","evidence":"scrollY 0 after save; 'Tattoo-sized…' hint absent until Models reopened"},
{"id":"UX-8","severity":"P1","title":"Overlong text: internal field name in error, no counter, misleading 'Try again in a moment', stuck 'Saving…'","file":"public/js/decision.js","line":154,"repro_steps":"Step 1: paste 56k chars into 'What are you deciding?' => 'Not saved to the server: decision_statement is too long (max 5000 characters).' (26b-too-long-statement-msg.png); switch to step 3 => 'Saving…' forever (28-status-after-wait.png); Lock => toast 'Your latest changes aren't on the server yet. Try again in a moment.' (30-lock-attempt-too-long.png)","suggested_fix":"Map field keys to labels; add maxlength + live counter (decision.js:217); keep the failure state across steps (decision.js:161,282); lock error should name the field and jump to it (decision.js:452)","evidence":"PUT /draft 400; status texts captured; lock correctly blocked"},
{"id":"UX-9","severity":"P1","title":"After a transient network failure while online, the draft stays local and status says 'when you're back online'","file":"public/js/decision.js","line":141,"repro_steps":"Draft open online; abort one PUT /draft; restore network; wait 15 s: status 'Saved on this phone only. It syncs when you're back online.', no banner, navigator.onLine true, localStorage dl:draft:* still present; syncs only on next edit or reload. Shot 82-unsynced-while-online.png","suggested_fix":"Retry with backoff on failure and on focus/visibilitychange; word as 'Couldn't reach the server — retrying…' when online","evidence":"LS ['dl:draft:9463…'], navigator.onLine True, banner False; next edit => ['Saved'] []"},
{"id":"UX-10","severity":"P1","title":"Form errors styled as grey hints, placed far from the field, no focus or aria-invalid; empty passphrase says 'isn't right'","file":"public/js/log.js","line":121,"repro_steps":"New > Write it myself > Start the draft with empty title => grey text under Keep private (19-start-draft-empty-title.png); Quick Dump 'job' (09-quickdump-short.png); sign-in with empty field (02-unlock-empty.png, main.js:73,79-90)","suggested_fix":"Error colour + icon under the offending field, aria-invalid + aria-describedby, focus the field; check for empty passphrase on the client","evidence":"#signin-error color rgb(78,93,114) same as .hint (app.css:146); aria-invalid None; focus stayed on submit button"},
{"id":"UX-11","severity":"P1","title":"Early review shows 'Review due since Jun 19, 2027' (future date, past tense)","file":"public/js/log.js","line":36,"repro_steps":"Locked decision > Review it now > Start the review > back to Log. Shot 39-log-with-review-in-progress.png","suggested_fix":"When review_date is in the future show 'Reviewing early · reflection in progress'","evidence":"Log text 'Review due since Jun 19, 2027' on Dec 19, 2026"},
{"id":"UX-12","severity":"P2","title":"Toasts cover controls on no-tab screens and vanish in ~2.6 s","file":"public/css/app.css","line":363,"repro_steps":"Quick Dump result toast covers 'Add option' (10-quickdump-loading.png); private toast covers 'Delete draft' (32-after-private.png); settings toast covers Restore (69-save-settings-click.png)","suggested_fix":"Anchor toasts to the bottom safe area on .no-tabs screens; scale duration with text length; tap to dismiss","evidence":"Screenshots; measured 2.6 s visibility"},
{"id":"UX-13","severity":"P2","title":"Ask header is shorter than other tabs; title jumps on tab switch","file":"public/css/app.css","line":69,"repro_steps":"Log -> Ask -> Wisdom; compare 04-after-signin-log-empty.png and 05-ask-empty.png","suggested_fix":".topbar min-height so empty left/right slots keep the same height","evidence":"Ask header getBoundingClientRect().height = 31.8 px vs ~52 px"},
{"id":"UX-14","severity":"P2","title":"Reopening a chat starts at the top instead of the latest message","file":"public/js/ask.js","line":28,"repro_steps":"Ask > Recent chats > open a multi-message thread. Shot 58b-ask-reopen-thread2-full.png","suggested_fix":"After rendering messages, scroll the last message into view","evidence":"scroll [0, 957]"},
{"id":"UX-15","severity":"P2","title":"Jargon and internals in UI: 'hat, haircut or tattoo', '(embedding)', model IDs, 'Judging'","file":"public/js/decision.js","line":267,"repro_steps":"Open any draft: coach buttons; Lessons shows 'No similar reviewed decisions yet (embedding).' (decision.js:395); chat shows 'gemini-3.8-flash'. Shots 11-quickdump-result.png, 89-coach-all.png","suggested_fix":"'How reversible is this?' with a legend; drop the method suffix; show tier names instead of model IDs; rename 'Judging'","evidence":"Screenshots"},
{"id":"UX-16","severity":"P2","title":"Quick Dump with Keep private still promises the coach will sort the note","file":"public/js/log.js","line":117,"repro_steps":"New > Quick Dump > tick Keep private > Turn into a draft: note pasted verbatim into title (cut at 200) and statement, toast only afterwards. Shots 86-quickdump-private-checked.png, 87-quickdump-private-result.png","suggested_fix":"When private is ticked, change helper text and button label, or switch to Write it myself","evidence":"Toast 'Private: your note stays here. Fill in the fields yourself.' appears only after submit (log.js:159)"},
{"id":"UX-17","severity":"P2","title":"Wisdom stat tiles look like tappable cards but do nothing","file":"public/js/wisdom.js","line":37,"repro_steps":"Wisdom > tap '0 Bad Luck'. Shot 49-wisdom-tile-tap.png","suggested_fix":"Make tiles filter buttons with aria-pressed, or remove the card border (app.css:294)","evidence":"Tiles are plain divs; URL and list unchanged"},
{"id":"UX-18","severity":"P2","title":"Markdown export shows enum verdict and UTC timestamps and omits the original note","file":"src/export.ts","line":144,"repro_steps":"Settings > Download as text (Markdown); file /tmp/ux/dl/decision-log-2026-12-20.md has 'earned_win (process sound, outcome good)', 'Locked: 2026-12-20T02:22:36Z'; no 'description' or draft review date (export.ts:97-105)","suggested_fix":"Use quadrant labels, human local dates, add an Original note section and the planned review date","evidence":"File contents; JSON has description and phase1.review_date"},
{"id":"UX-19","severity":"P2","title":"Restore summary vague and its counts don't match","file":"public/js/wisdom.js","line":238,"repro_steps":"Restore the backup just downloaded => '…5 items were skipped, mostly because they're already here.' while it held 5 decisions, 2 chats, 12 messages. Shot 78-restore-result.png","suggested_fix":"Say 'Everything in this backup is already here (5 decisions, 2 chats)'; list skips that aren't duplicates","evidence":"Screenshot and JSON counts"},
{"id":"UX-20","severity":"P2","title":"Signing in from a deep link drops the destination","file":"public/js/main.js","line":88,"repro_steps":"Signed out, open #/d/<id>/audit, sign in => lands on #/","suggested_fix":"Remember location.hash before sign-in and return to it","evidence":"after signin from deep link: http://127.0.0.1:8705/#/"},
{"id":"UX-21","severity":"P2","title":"Returning to the Log loses scroll position","file":"public/js/main.js","line":45,"repro_steps":"Scroll Log to y=130, open a decision, go back (arrow or browser) => scrollY 0. Shots 102-log-scrolled.png, 103-log-after-back-scroll.png","suggested_fix":"Store scrollY per route and restore it when returning to #/","evidence":"after in-app back scrollY 0; after browser back scrollY 0"},
{"id":"UX-22","severity":"P2","title":"Disabled controls look enabled; coach-off Ask contradicts itself","file":"public/js/decision.js","line":530,"repro_steps":"Review in progress: disabled Audit tab looks like the others (93-review-tabs-audit-disabled.png). Gemini off: Ask composer disabled but looks normal, still says 'Gemini sees only this chat', no link to Settings (97-ask-gemini-off-saved.png)","suggested_fix":"Dim disabled controls and explain why; link Settings and hide tier controls when the coach is off","evidence":"send disabled True, textarea disabled True, visually unchanged"},
{"id":"UX-23","severity":"P2","title":"Silent title truncation; 'Context' copied into the decision statement","file":"public/js/decision.js","line":212,"repro_steps":"Paste a 600-char title => cut to 200 with no feedback; Write it myself with Context => text appears in 'What are you deciding?' (101-context-under-original-note.png; log.js:140-147)","suggested_fix":"Counter at the limit; keep Context only under 'Your original note' or relabel it","evidence":"maxlength 200 len 200; screenshot"},
{"id":"UX-24","severity":"P2","title":"Settings, export and sign out reachable only via a gear on Wisdom; no restore path from empty Log","file":"public/js/wisdom.js","line":64,"repro_steps":"From Log or Ask there is no route to Settings; Settings highlights the Wisdom tab. Shots 04-after-signin-log-empty.png, 64-settings.png","suggested_fix":"Put the gear in every tab's top bar; add 'Restoring from a backup?' to the Log empty state","evidence":"Screenshots"},
{"id":"UX-25","severity":"P2","title":"'Still needed' items are not links; past review date not flagged at the field","file":"public/js/decision.js","line":290,"repro_steps":"Step 3 with date 01/01/2025: only the bottom list mentions it; missing chosen option is on step 1. Shot 24-past-review-date.png","suggested_fix":"Make each item jump to its step and focus the field; mark the date field invalid","evidence":"Screenshot"},
{"id":"UX-26","severity":"P2","title":"Reflection accepts one-character answers","file":"public/js/decision.js","line":512,"repro_steps":"Reflect with 'ok' / 'no' / 'x' => Complete enabled. Shot 38-review-short-answers.png","suggested_fix":"Soft minimum with a nudge for 'What actually happened?'; allow 'nothing' for 'What did you miss?'","evidence":"complete disabled False"},
{"id":"UX-27","severity":"P2","title":"Sign-out unsynced warning offers no way to sync or say which draft","file":"public/js/wisdom.js","line":149,"repro_steps":"Make a draft change fail to sync, Settings > Sign out of this phone. Shot 80-signout-unsynced.png","suggested_fix":"Add a 'Sync now' action (syncDrafts) and name the draft","evidence":"Sheet text '1 draft change hasn't synced yet and will be lost.'"}
]
```
