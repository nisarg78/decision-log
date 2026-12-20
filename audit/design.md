# Design, polish and accessibility audit (`design-polish-a11y`)

**What I ran.** I used three skills: `agentic-council:visual-audit` (squint test, hierarchy, type, colour, spacing, consistency), `agentic-council:a11y-audit` (WCAG 2.2 AA: keyboard, focus, screen reader, contrast, ARIA, motion, forms) and `anthropic-skills:frontend-design` (used for judgement about the ledger direction and for the fix proposals).

My own server ran on :8706, with fake Gemini on :8716. To seed it I ran `scripts/ui_check.py --schemes light` once on a fresh database; it passed with 0 problems. I then added data through the API (`audit/design/scripts/seed_more.py`, `seed2.py`):
- a draft with a 200-character title that includes a long run with no spaces;
- a private, complete draft;
- a locked decision;
- a decision due for review;
- a chat message containing a 200+ character unbroken URL and a long unbroken word;
- 8 complete drafts, one per viewport and scheme, used for the real lock flow.

I captured screenshots with Playwright and Chrome at 375×667, 390×844, 430×932 (mobile emulation, DPR 2) and 1280×800, in light and dark: 553 PNGs in `audit/design/shots/`, named `<scheme>-<width>-<screen>[-full].png`. I looked at them at full size with Read.

Automated checks:
- **Per screen:** horizontal overflow, tap targets, input font size, content crossing the margin line, toast overlap. Script: `pass1.py`, results in `pass1.json`.
- **Real lock and Quick Dump flows:** `pass2.py`.
- **Keyboard walk:** 40 Tabs per screen, recording focus ring, clipping and obscuring, focus after route change and after sheets. Script `kb.py`, results `kb.json`, screenshots `kb-*.png`.
- **axe-core 4.14.1:** injected only in `bypass_csp` contexts, on 15 screens × 2 schemes (`axe_run.py`, `axe.json`).
- **Contrast:** computed for every token pair (`contrast.py`).
- **PWA:** Chrome CDP `Page.getAppManifest` and `getInstallabilityErrors`; icons checked with Pillow.

All scripts and JSON are in `audit/design/scripts/`. I did not edit the app and stopped my server at the end.

**What I couldn't run.**
- **No iOS device or Safari.** I could not confirm how `apple-mobile-web-app-status-bar-style`, standalone splash and native checkbox/radio rendering look on an iPhone. Those points are recommendations or are listed under Not confirmed.
- **No real screen reader.** VoiceOver behaviour is inferred from code and the DOM.

**Visual summary (visual-audit): score 7/10.** The ledger direction (ruled paper, ink, red margin line, pencil-dashed drafts, the serif record) is distinctive and consistent on a phone. The squint test passes on every mobile screen: the screen title, then the primary ink or red action. The problems are interaction chrome laid on top of that system: toasts, checkboxes, focus handling, field borders, and a desktop layout that pulls the system apart.

## Findings (most severe first)

### DES-1 · P1 · The toast covers controls and wraps into a narrow 3–4-line block
- **file:** `public/css/app.css:363-368` (also `public/js/log.js:172`)
- **repro:** Use Quick Dump at 390×844; the "The coach filled in what it could…" toast lands on top of **Add option**. Real flow: `audit/design/shots/light-390-quickdump-toast.png`, `dark-390-quickdump-toast.png`.
  - At 375×667 the same toast covers the **Option 2** input and **Add option** (`light-375-toast-capture.png`).
  - At 430×932 it covers **Next: Your thinking** (113×44 px overlap; `pass1.json` → `light-430.toast-capture`).
  - In Ask, an error toast covers the composer textarea (195×37 px) for 6 s (`light-390-toast-composer.png`).
  - On the Log, the offline toast covers an entry (`light-390-offline-log.png`).
  - It never covers the tab bar, because it sits 1 rem above it.
- **Root cause:**
  - `left:50%` plus `translateX(-50%)` makes the toast shrink-to-fit inside the remaining 50% of the viewport, so at 390 px it is only 195 px wide and 83 px tall. `max-width: calc(100vw - 2rem)` is never reached.
  - It is also positioned as if a tab bar were present on screens that have none (Draft, Locked, Review).
- **suggested fix:**
  ```css
  .toast{left:1rem;right:1rem;margin-inline:auto;width:fit-content;max-width:min(28rem,calc(100vw - 2rem));transform:none;
    top:calc(var(--safe-top) + 3.75rem);bottom:auto;text-align:center;pointer-events:none}
  ```
  This puts it just under the top bar, at full width, on one or two lines, so it never meets the composer, **Add option**, sheets or the tab bar. Also:
  - Replace "The coach filled in what it could…" with an inline `.note` at the top of step 1, the same pattern as "It's on the record".
  - Drop the offline toast, because the banner already says the same thing (`main.js:144`).
- **evidence:** `pass1.json` / `pass2.json` `*toast*` keys list each overlapped element with its overlap size. Screenshots are named above.

### DES-2 · P1 · The "Locked." toast repeats what the Locked screen already says
- **file:** `public/js/decision.js:457`
- **repro:** Lock any complete draft. The Locked screen opens with the note "It's on the record. Come back in 45 days…" and the red stamp "Locked Dec 19, 2026, 9:29 PM. It can't be changed.", and a "Locked." toast also appears. At 375 the toast covers "Join (chosen)" in the record. It is still visible after pressing Back to the log, so it says "Locked." over the Log.
  - Screenshots: `light-375-locked-just-toast.png`, `dark-390-locked-just-toast.png`, `light-390-toast-persists-on-log.png`.
  - In all 8 combinations, `pass2.json` shows `toast_after_back = "Locked."`.
- **suggested fix:** Delete `toast("Locked.");`. To make up for the lost announcement, give the just-locked note `tabindex="-1"` and move focus to it after `renderLocked(locked, true)` (see DES-4), or give the note `role="status"`.
- **evidence:** screenshots and `pass2.json` above.

### DES-3 · P1 · "Keep private" and "Use Gemini" are bare browser checkboxes
- **file:** `public/js/log.js:116-119`, `public/js/decision.js:296-299`, `public/js/wisdom.js:72-75`, `public/css/app.css:170-174`
- **repro:** New decision, draft step Privacy, and Settings. The control is a 22×22 native checkbox at the right end of the row.
  - The label row gives a hit area of 44 px or more, so this is not a target-size failure. It is a polish and clarity problem on the two most consequential privacy switches.
  - In dark mode the checked box is a cream square, and the 2 px cream focus shadow merges into it, so focus can't be seen (`kb-dark-1280-toggle-focus.png`).
  - When disabled offline it fades to an ambiguous grey tick (`light-390-offline-draft.png`).
  - Other screenshots: `light-390-new-dump.png`, `light-390-settings.png`.
- **suggested fix (switch spec).** Keep a native checkbox so the form semantics and the label click still work, and style it as a switch.

  Markup (once in a helper, used in all 3 places):
  ```html
  <label class="switch-row" for="private">
    <span><b>Keep private</b><span class="small muted" id="private-d">Never sent to Gemini, not even to find similar decisions.</span></span>
    <span class="switch-wrap"><input type="checkbox" role="switch" id="private" class="switch" aria-describedby="private-d"><span class="switch-state" aria-hidden="true"></span></span>
  </label>
  ```
  CSS:
  ```css
  .switch-row{display:flex;align-items:center;justify-content:space-between;gap:1rem;min-height:var(--tap);padding:.5rem 0;cursor:pointer}
  .switch-row .small{display:block;line-height:1.35;margin-top:.15rem}
  .switch-wrap{display:inline-flex;align-items:center;gap:.5rem;flex:none}
  .switch{appearance:none;-webkit-appearance:none;position:relative;flex:none;margin:0;width:3.25rem;height:2rem;border-radius:999px;
    background:var(--paper);border:2px solid var(--pencil);cursor:pointer;transition:background-color 160ms var(--ease),border-color 160ms var(--ease)}
  .switch::before{content:"";position:absolute;top:2px;left:2px;width:1.5rem;height:1.5rem;border-radius:50%;background:var(--pencil);
    transition:transform 160ms var(--ease)}
  .switch:checked{background:var(--ink);border-color:var(--ink)}
  .switch:checked::before{transform:translateX(1.25rem);background:var(--paper)}
  .switch:focus-visible{outline:2.5px solid var(--margin);outline-offset:3px}
  .switch-state{font:600 var(--step--1) var(--sans);color:var(--ink-soft);min-width:1.9rem}
  .switch-state::after{content:"Off"} .switch:checked + .switch-state::after{content:"On";color:var(--ink)}
  .switch:disabled,.switch:disabled + .switch-state{opacity:.5;cursor:not-allowed}
  @media (forced-colors:active){.switch{border-color:CanvasText}.switch:checked{background:Highlight}.switch::before{background:CanvasText}}
  ```
  How it meets the requirements:
  - **Not colour alone:** state is shown by the thumb position plus the "On"/"Off" text.
  - **Target:** the whole label row is 44 px or more, and the track is 52×32.
  - **Focus ring:** red margin colour, which is distinct from the ink fill in both themes.
  - **Contrast (computed):**
    - Off-track border `--pencil` on paper: 4.89:1 light, 6.64:1 dark (≥3:1 non-text).
    - On-track ink on paper: 13.93:1 light, 14.93:1 dark.
    - Thumb paper on ink: 13.93:1 light, 14.93:1 dark.
    - Same values with the proposed DES-12 palette: 6.03:1 off, 12.68:1 on.
  - **Motion:** the existing reduced-motion block already cuts the 160 ms slide to 1 ms.
- **evidence:** `pass1.json`: in all 4 widths, `(visual) input#private-toggle box 22x22 inside 338x79 label` (and similar). Screenshots as listed.

### DES-4 · P1 · Focus is dropped to `<body>` after every route change and tab activation
- **file:** `public/js/main.js:43-58` (`frame()`), `public/js/decision.js:533`, `decision.js:340-345`
- **repro:** Keyboard at 390 or 1280 (`kb.json` → `*-flows`):
  - Enter on a Log entry → `after_enter_on_entry: BODY`.
  - Enter on the "Ask" tab bar link → `BODY`.
  - Enter on the Review "Reflect" tab → `BODY`.
  - Remove an option with ×: `after_remove_option` → `BODY`.
  - After locking → `focus_after_lock: BODY` (`pass2.json`).
  - `<main tabindex="-1">` exists but nothing ever focuses it. A screen-reader user hears nothing after navigating, and the next Tab restarts from the top bar.
- **suggested fix:**
  - At the end of `route()`, after `await view(m)`, add `if (document.activeElement === document.body || !document.contains(document.activeElement)) ($("#main h2, #main h1") ?? $("#main")).focus({preventScroll:true});`. Give the first `h2` `tabindex="-1"`, or focus `<main>`, and add `main:focus{outline:none}`; it already has `outline:none`.
  - Keep the existing step-heading and new-input focus behaviour.
  - On removing an option, focus the previous row's input, or **Add option** if none is left.
  - Also set `document.title = \`${title} – Decision Log\`` in `frame()`, so screen readers and browser history get a page name.
- **evidence:** `audit/design/scripts/kb.json`.

### DES-5 · P1 · Keyboard focus lands under the fixed tab bar and top bar (WCAG 2.4.11 Focus Not Obscured)
- **file:** `public/css/app.css:48` (no `scroll-padding`), `:335-342`, `:69-77`
- **repro:**
  - Settings at 1280×800, Tab to **Sign out of this phone**: the tab bar covers 99% of it (`audit/design/shots/kb-light-1280-settings-08.png`).
  - At 390, Shift-Tabbing back to **Use Gemini** leaves it 100% under the top bar.
  - In the Log, the first entry is 69% under the top bar, and the last one is 31–33% under the tab bar (`kb.json` → `obscured`).
- **suggested fix:**
  ```css
  html{scroll-padding-top:calc(var(--safe-top) + 4rem);scroll-padding-bottom:calc(var(--tabbar-h) + var(--safe-bottom) + 1rem)}
  ```
  Screens without a tab bar can override this to `calc(var(--safe-bottom) + 1rem)` via `body:has(main.no-tabs)`. For Ask, add the composer height: `body:has(.composer) { scroll-padding-bottom: calc(var(--tabbar-h) + 5rem) }`.
- **evidence:** `kb.json`, `kb-light-1280-settings-08.png`.

### DES-6 · P1 · Field borders are 1.44:1 (light) and 1.31:1 (dark); WCAG 1.4.11 needs 3:1
- **file:** `public/css/app.css:151` (`border:1px solid var(--rule)`), tokens at `:8` and `:36`
- **repro:**
  - Light: `--rule` #C9D6CB on `--raised` #F8FBF7 is 1.44:1; on paper it is 1.34:1.
  - Dark: #33343C on #1F2026 is 1.31:1.
  - A text field is identified only by that border and by a fill that is 1.07:1 against the page. In dark mode the inputs nearly disappear (`dark-390-toast-capture.png`, `dark-375-toast-capture.png`).
- **suggested fix:** Add a separate `--field-border` token and keep `--rule` for decorative hairlines:
  - Light `--field-border: #6F7D73`: 4.15:1 on raised, 3.84:1 on paper.
  - Dark (current palette) `#7C776D`: 3.65:1 / 4.02:1.
  - Dark (DES-12 palette) `#827D72`: 3.70:1 / 4.11:1.

  Apply it to `input, textarea, select` and to `.summary-grid div` if the tiles should read as controls; otherwise leave the tiles alone.
- **evidence:** `audit/design/scripts/contrast.py` output (table below).

### DES-7 · P1 · The Review "tabs" use `role=tablist` without the tab pattern
- **file:** `public/js/decision.js:529-533`
- **repro:** On a reviewed decision, focus the **Audit** tab and press ←: nothing happens, and the URL stays on `/audit` (`kb.json` → `tablist_arrowleft`).
  - All three tabs sit in the Tab order (no roving `tabindex`).
  - The tabs have no `id`, and the tabpanel has no `aria-labelledby`.
  - Enter on a tab re-renders the whole screen and focus falls to `<body>`.
  - A screen reader announces "tab, 2 of 3", but the keys it suggests don't work.
- **suggested fix (simplest, matches the behaviour):** These are page links, not in-page tabs.
  ```html
  <nav class="segmented" aria-label="Review sections"><a href="#/d/ID/original" aria-current="page">Original</a>…</nav>
  ```
  Style `[aria-current=page]` like `[aria-pressed=true]`. Render the disabled **Audit** as `<span aria-disabled="true">`. Focus the panel heading after navigation (DES-4).

  If you keep `role=tab`:
  - Add `id="tab-<k>"`, `tabindex` 0 on the selected tab and -1 on the others, and ←/→/Home/End handlers that move focus and activate.
  - Add `aria-labelledby="tab-<k>"` on the panel.
  - Restore focus to the selected tab after re-render.
- **evidence:** `kb.json`: `tab_attrs` and `tabpanel_attrs` show `id:""`, `tabindex:null`, `labelledby:null`.

### DES-8 · P1 · The focus ring on segmented controls is clipped and almost invisible on the selected segment
- **file:** `public/css/app.css:179` (`overflow:hidden`), `:65`, `:191`
- **repro:**
  - Tab to **Balanced** in Ask, which is the selected segment. The 2.5 px ink ring with 2 px offset is cut off by the container's `overflow:hidden`, and what is left is ink next to an ink fill (`kb-light-1280-segmented-focus.png`, `kb-dark-1280-segmented-focus.png`).
  - `kb.json` flags `clip=segmented` for every step button, review tab, model tier, Quick Dump / Write and Held / Didn't hold option.
  - The radio-label segments use an inset red ring, which works (`kb-dark-1280-radioseg-focus.png`), but the `<button>` segments do not.
- **suggested fix:**
  ```css
  .segmented > button:focus-visible{outline:2.5px solid var(--margin);outline-offset:-5px;border-radius:6px}
  ```
  Or drop `overflow:hidden` and round the first and last child instead. Use the red margin colour for every focus ring that sits on an ink fill (chips, pills, filled icon buttons) so the ring is never ink on ink.
- **evidence:** screenshots plus `kb.json`.

### DES-9 · P1 · At 1280×800 the layout falls apart: the margin line, top bar actions and tab bar sit at the window edges, away from the centred column
- **file:** `public/css/app.css:60-63`, `:69-77`, `:335-342`, `:352-357`, `:381`
- **repro:**
  - The content column is centred and readable: max 40 rem, a measure of about 70 characters, x = 384–928. That part works.
  - The red margin line stays at **x = 52** because it is fixed to the viewport, 330 px left of the text, so the ledger metaphor and the Log entries' left stripes no longer line up with it.
  - The back and + buttons sit at x = 32 and x = 1226.
  - The tab bar spreads Log, Ask and Wisdom across 1280 px (x = 213, 640, 1066).
  - The bottom sheet is a 640 px slab glued to the bottom edge.
  - Screenshots: `light-1280-log.png`, `dark-1280-log-empty.png`, `light-1280-signin.png`, `light-1280-lock-sheet.png`, `dark-1280-ask-thread-long.png`.
- **suggested fix:**
  ```css
  @media (min-width:48rem){
    .margin-rule{left:calc(max(0px, 50% - 20rem) + var(--gutter) - .75rem)}
    .topbar{padding-inline:max(var(--pad), calc(50% - 20rem))}
    .tabbar{left:50%;right:auto;width:min(40rem,100%);transform:translateX(-50%);border-inline:1px solid var(--rule);border-radius:12px 12px 0 0}
    dialog.sheet{margin:auto;max-width:28rem;border:1.5px solid var(--ink);border-radius:16px;padding-bottom:1.25rem}
  }
  ```
  The sign-in form can sit inside the same column, aligned with the line, instead of centred on the window.
- **evidence:** screenshots listed. `empty-audit.json` → `marginX: [52, 53.5]` at 1280.

### DES-10 · P1 · The select has no dropdown arrow, and the collapsible sections have no expand marker
- **file:** `public/css/app.css:147-153` (`appearance:none` on `select` without a chevron), `:254` (`summary{display:flex}` removes the `::marker`)
- **repro:**
  - Settings: "Default model for new chats" looks like a plain text field (`light-390-settings.png`). `pass2.json` shows `select_bg: ["none","none"]`.
  - "Models" and "Your original note" have no triangle; `summary_display: flex`. Nothing tells the user they expand.
- **suggested fix:**
  - Select: `select{padding-right:2.5rem;background:var(--raised) url("data:image/svg+xml,…chevron…") no-repeat right .8rem center/1rem}`. The CSP already allows `data:` images. Or use a `::after` on a wrapper with a `--ink` mask.
  - Summary:
    ```css
    details.fold summary{list-style:none}
    details.fold summary::after{content:"";margin-left:auto;width:.6rem;height:.6rem;border-right:2px solid currentColor;border-bottom:2px solid currentColor;transform:rotate(45deg);transition:transform 160ms var(--ease)}
    details.fold[open] summary::after{transform:rotate(-135deg)}
    ```
- **evidence:** screenshots plus `pass2.json`.

### DES-11 · P1 · The offline banner is a heavy sticky block that hides form content, and it is shown together with a duplicate toast
- **file:** `public/css/app.css:231-235`, `public/js/main.js:53`, `:144`
- **repro:** Go offline on any screen.
  - A full-ink, 3-line banner (83 px at 390) sticks under the top bar and covers whatever scrolls beneath it. In the draft it hides the "What are you deciding?" field while you type (`light-390-offline-draft.png`).
  - At the same time a second, 3-line toast with similar wording appears (`light-390-offline-log.png`).
- **suggested fix:**
  - Make it a slim, non-sticky strip in the margin language: `.banner{position:static;background:var(--margin-soft);color:var(--ink);border-left:3px solid var(--margin);font-weight:500}`.
  - Shorten the copy to "Offline. Changes stay on this phone until you reconnect."
  - Remove the offline toast (`main.js:144`).
- **evidence:** screenshots.

### DES-12 · P2 · Dark mode is legible, but the cool near-black and large cream fills are harsh; I propose a warm charcoal palette
- **file:** `public/css/app.css:32-45`, `:270`, `:313`, `:363`
- **finding:**
  - The current dark text passes everywhere: ink #EEEAE2 on #16171B is 14.93:1.
  - The paper is blue-black (B > R) while the ink is warm cream, so the temperatures clash.
  - The glare comes from big cream fills: the toast, the "Earned" quadrant cell, the user chat bubble, and selected segments (`dark-1280-completed-audit.png`, `dark-390-toast-capture.png`).
- **suggested fix (all ratios computed):**

  | token | proposed | pair | ratio |
  |---|---|---|---|
  | `--paper` | #1E1D1A | ink on paper | 12.68:1 |
  | `--raised` | #272622 | ink on raised | 11.39:1 |
  | `--rule` | #3D3B36 | ink-soft on paper / raised | 7.47:1 / 6.72:1 |
  | `--field-border` (new) | #827D72 | pencil on paper / raised | 6.03:1 / 5.42:1 |
  | `--ink` | #E4DFD3 | margin on paper / raised | 6.51:1 / 5.85:1 |
  | `--ink-soft` | #B3AC9E | on-margin on margin | 6.51:1 |
  | `--pencil` | #A19A8C | held on paper | 8.65:1 |
  | `--margin` | #E08A7E | paper on ink (button text) | 12.68:1 |
  | `--on-margin` | #1E1D1A | ink / ink-soft / margin on margin-soft (#352A26) | 10.46:1 / 6.16:1 / 5.37:1 |
  | `--held` | #8FC6A3 | field-border on raised / paper | 3.70:1 / 4.11:1 (non-text) |

  Also:
  - Set `theme-color` dark to #1E1D1A.
  - In dark mode, render the toast as `background:var(--raised);color:var(--ink);border:1px solid var(--field-border)` (11.39:1).
  - Render the "here" quadrant cell as `background:#3A3730; color:var(--ink)` (8.93:1) with a 3 px `--margin` inset border, instead of a full cream square.
- **evidence:** `audit/design/scripts/contrast.py` output.

### DES-13 · P2 · Error toasts use `role=status`, and toasts survive route changes
- **file:** `public/index.html:24`, `public/js/util.js:61-69`
- **repro:**
  - `toast(msg, true)` only adds `.is-error`, so errors are announced politely (if at all; see Not confirmed).
  - A toast shown before `app.go()` stays up on the next screen. Example: "Locked." over the Log (`light-390-toast-persists-on-log.png`).
- **suggested fix:**
  - Use two regions, `<div id="toast" role="status">` and `<div id="toast-alert" role="alert">`. Keep both rendered and visually hidden when empty, instead of toggling `hidden`, so updates are announced.
  - Clear the toast in `frame()` unless it was marked `persist:true`.
- **evidence:** code plus screenshot.

### DES-14 · P2 · The "Private" tag's lock icon is 0×0 and never shows
- **file:** `public/css/app.css:223`
- **repro:** Log → "Sell the old car privately" → the meta row shows "Private" with no icon (`light-390-log.png`). Measured: `.private-tag svg` → `[0, 0]` (`scripts/p_priv.py`). An SVG with only a `viewBox`, inside an inline-flex container, collapses.
- **suggested fix:** `.private-tag svg{width:.9rem;height:.9rem;flex:none}`
- **evidence:** probe output `[[0, 0, 'block']]`.

### DES-15 · P2 · Very long titles take 7 lines in the Log; there is no clamp
- **file:** `public/css/app.css:208`
- **repro:** A 200-character title takes 7 lines and about 330 px at 390 (`light-390-log-full.png`). Unbroken runs wrap correctly (`overflow-wrap:anywhere`), and the top bar title truncates with an ellipsis (`light-390-ask-thread-long.png`), so only the clamp is missing.
- **suggested fix:** `.entry-title{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}`. Optionally clamp `.entry-rule` to 2 lines. The detail screens keep the full title.
- **evidence:** screenshot.

### DES-16 · P2 · The draft step "Judging" fails label-in-name (axe: serious)
- **file:** `public/js/decision.js:184`
- **repro:** axe `label-content-name-mismatch` on `button[data-step="2"]`: the visible text is "Judging" but the accessible name is "Step 3: How you'll judge it" (`axe.json`, light and dark). A voice-control user saying "tap Judging" fails.
- **suggested fix:** `aria-label="Step 3: Judging, how you'll judge it${done ? ', done' : ''}"`, or drop the aria-label and add a visually hidden ", done" span.
- **evidence:** `axe.json`.

### DES-17 · P2 · The sign-in screen has no `<main>` landmark (axe: moderate)
- **file:** `public/js/main.js:64-77`
- **repro:** axe on the signed-out screen reports `landmark-one-main` and `region` (4 nodes).
- **suggested fix:** `<main class="signin">…</main>`
- **evidence:** `axe.json`.

### DES-18 · P2 · The model placeholders carry information but use the browser grey (4.42:1 light, 3.53:1 dark)
- **file:** `public/js/wisdom.js:89`, `public/css/app.css` (no `::placeholder` rule)
- **repro:** Settings → Models. The placeholder shows the active model name; its computed colour is `rgb(117,117,117)` in both schemes (`pass2.json`).
- **suggested fix:** `::placeholder{color:var(--pencil);opacity:1}` gives 5.28:1 light and 6.02:1 dark.
- **evidence:** `pass2.json` plus `contrast.py`.

### DES-19 · P2 · Log and Wisdom dates use the UTC day; the detail screens use local time
- **file:** `public/js/log.js:33`, `:38`, `public/js/wisdom.js:46`
- **repro:** In UTC−5, a decision locked at 9:22 PM shows "Locked Dec 20, 2026" in the Log (`light-390-log-full.png`) but "Locked Dec 19, 2026, 9:22 PM" on its own screen (`light-390-locked.png`). The cause is `locked_at.slice(0,10)` and `completed_at.slice(0,10)`.
- **suggested fix:** Format with the local date, e.g. `fmtTime`-style `Intl` with `{month:'short',day:'numeric',year:'numeric'}` on `new Date(iso)`.
- **evidence:** screenshots.

### DES-20 · P2 · No hover states on desktop, and the quiet/danger buttons sit visually indented
- **file:** `public/css/app.css:105-121`
- **repro:**
  - There is no `:hover` rule anywhere in `app.css`, so at 1280 nothing responds to the pointer.
  - `.btn-quiet` and `.btn-danger` keep 1.1 rem of padding with no border, so "Lessons from similar decisions", "Delete draft", "Delete this chat" and "Sign out" start 18 px right of the column edge (`light-390-draft-step3-full.png`, `light-390-settings-test-gemini-full.png`).
- **suggested fix:**
  ```css
  @media (hover:hover){
    .btn:hover:not(:disabled){filter:brightness(1.08)}
    .btn-outline:hover,.chip:hover,.pill:hover{background:var(--margin-soft)}
    .entry a:hover{background:var(--raised)}
  }
  .btn-quiet,.btn-danger{padding-inline:0;justify-content:flex-start}
  ```
- **evidence:** grep shows no `hover` in `app.css`; screenshots.

### DES-21 · P2 · Segment dividers are lost to selector specificity
- **file:** `public/css/app.css:181-186`
- **repro:** `.segmented button, .segmented label {border:0}` (specificity 0,1,1) overrides `.segmented > * + * {border-left:…}` (0,1,0). Unselected neighbours run together: "Original Reflect" in `light-390-completed-audit-full.png`, "Held Didn't hold" in `light-390-review-reflect-full.png`.
- **suggested fix:** `.segmented > :is(button,label) + :is(button,label){border-left:1.5px solid var(--ink)}`
- **evidence:** screenshots.

### DES-22 · P2 · The sheet's focus order runs opposite to its visual order
- **file:** `public/css/app.css:362` (`column-reverse`), `public/js/util.js:92`
- **repro:** Open "Delete draft". Focus starts on **Cancel**, which is drawn at the bottom; Tab then goes up to **Delete draft** (`kb.json` → `sheet_initial_focus`, `sheet_tab1`; `kb-light-1280-sheet-focus.png`).
  - Initial focus on the safe action is correct.
  - The reversed DOM order breaks WCAG 2.4.3 expectations.
- **suggested fix:** Use `flex-direction:column`, list the primary action first in the DOM, and set `autofocus` on Cancel, so focus starts on the safe choice and Tab order follows the screen.
- **evidence:** `kb.json`.

### DES-23 · P2 · PWA manifest polish: no maskable icon, no `id`, light-only colours, a 180 px icon listed instead of 192
- **file:** `public/manifest.webmanifest:1-14`, `public/index.html:13`
- **repro:**
  - Chrome reports no manifest errors (`Page.getAppManifest` → `errors: []`); the only installability error is `in-incognito` (an ephemeral test context). `getAppId` recommends `id: "/"`.
  - Icons are crisp, opaque and full-bleed (180×180 and 512×512 RGB). But neither has `purpose:"maskable"`, and the grid's corners fall outside the 80% safe circle (`audit/design/shots/icon-512-maskable-safezone.png`), so an Android circle mask would clip them.
  - `background_color` and `theme_color` are light only. HTML `theme-color` has both schemes, which is correct.
  - The icon highlights the top-right "Bad Luck" cell, while the app highlights its result cell. That is intentional or not; it is a matter of taste.
- **suggested fix:**
  - Add `"id":"/"`.
  - Add a `icon-192.png` "any".
  - Add `icon-maskable-512.png` with the grid scaled to about 70% and centred, `"purpose":"maskable"`.
  - Optionally add `"orientation":"portrait"`.
  - iOS: to let the paper colour run under the status bar in both schemes, use `apple-mobile-web-app-status-bar-style` = `black-translucent`. The top bar already pads by `env(safe-area-inset-top)`. This is not verified on a device.
- **evidence:** CDP output in `scripts/p_manifest.py` run; Pillow measurements.

### DES-24 · P2 · The error-screen link uses the browser default colour (blue/purple in dark mode)
- **file:** `public/js/main.js:121`; there is no global `a` rule in `app.css`
- **repro:** Open `#/d/00000000-0000-4000-8000-000000000000`. "Back to the log" is rendered #9E9EFF-ish on charcoal, off-palette (`dark-390-error-state.png`). The screen also has no back button in the top bar.
- **suggested fix:** `a{color:var(--ink);text-underline-offset:3px}`, and pass `left: backLink()` to the error `frame()`.
- **evidence:** screenshot.

### DES-25 · P2 · The Gemini test result shows double markers (• ✓)
- **file:** `public/js/wisdom.js:166-170`
- **repro:** Settings → Test Gemini. Each row has both a list bullet and a ✓ or ✗ (`light-390-settings-test-gemini-full.png`).
- **suggested fix:** `.problems.checks{list-style:none;padding-left:0}`. Keep ✓ and ✗ and also the words "OK" / "Problem" (colour is not used here, so the text label is fine).
- **evidence:** screenshot.

## Contrast report (computed, WCAG 2.x)

| pair | light (current) | dark (current) | dark (proposed) |
|---|---|---|---|
| ink / paper | 13.93 | 14.93 | 12.68 |
| ink / raised | 15.02 | 13.54 | 11.39 |
| ink-soft / paper | 5.96 | 8.58 | 7.47 |
| ink-soft / raised | 6.43 | 7.78 | 6.72 |
| pencil / paper | 4.89 | 6.64 | 6.03 |
| margin / paper | 5.24 | 6.79 | 6.51 |
| on-margin / margin | 5.90 | 6.79 | 6.51 |
| held / paper | 5.63 | 9.55 | 8.65 |
| ink / margin-soft (due row) | 12.10 | 12.49 | 10.46 |
| margin / margin-soft | 4.56 | 5.68 | 5.37 |
| **field border (rule) / raised** | **1.44 ✗** | **1.31 ✗** | 3.70 (with `--field-border`) |
| placeholder #757575 / raised | 4.42 ✗ | 3.53 ✗ | (use pencil: 5.42) |

## Passed checks
- **No horizontal overflow:** none at any of the 4 viewports × 2 schemes × about 25 screens (`pass1.json`, `overflow: null` everywhere).
- **Tap targets:** every interactive element is at least 44×44, counting a checkbox or radio by its label (375, 390, 430, 1280).
- **Input font size:** every input is 17 px (≥16 px).
- **Margin line:** no text or control touches or crosses it at any viewport. The only things on the line are the Log entries' status stripes, which are drawn on it on purpose; the text starts 15 px to the right.
- **Text contrast:** every text token pair is ≥4.5:1 in both themes (table above). axe found **0** `color-contrast` violations on 30 screen runs. Its only other violations are DES-16 and DES-17.
- **Unbroken text:** long URLs and words wrap inside chat bubbles and Log titles (`overflow-wrap:anywhere`). Top bar titles truncate with an ellipsis.
- **prefers-reduced-motion:**
  - The sheet animation goes from 0.22 s to 0.001 s, and button transitions from 0.12 s to 0.001 s (`pass2.json`).
  - The spinner becomes static.
  - `scrollToEl` and chat scrolling use `auto`.
  - Motion is limited to the sheet rise (220 ms ease-out) and the button press scale, both of which answer a user action.
- **Focus rings:** a visible ring appears on every focusable element in both themes. The only exception is the clipped segments (DES-8).
- **Focus moves sensibly in these cases:**
  - The sheet returns focus to its opener on Escape (`lock-btn` and `delete-btn`, in all 8 combinations).
  - **Add option** focuses the new input.
  - Changing step focuses the step heading.
- **Toasts never cover the tab bar.** The sign-in error uses `role=alert`. The draft and reflection save state uses `aria-live`.
- **ARIA groups:** `aria-pressed` groups (mode, model tier, Use my decisions, wisdom filters) and the `radiogroup` Held / Didn't hold are correct. The quadrant has `role=img` with a full text alternative.
- **PWA:**
  - The manifest parses in Chrome with no errors, uses `display: standalone`, and has correct `start_url` and `scope`.
  - The manifest is served as `application/manifest+json`.
  - `theme-color` meta is set for both schemes, and `apple-touch-icon` is 180×180, opaque and crisp.
- **Desktop column:** at 1280 the column is centred and comfortable: 40 rem max and about 70 characters per line. The problem is only the chrome around it (DES-9).
- **No console errors** on any screen in any combination. The empty, loading ("Opening the ledger…") and error states all render inside the design system (`*-log-empty.png`, `*-wisdom-empty.png`, `light-390-loading-state.png`, `dark-390-error-state.png`).

## Not confirmed
- **Toast announcements on VoiceOver:** the toast's live region is `hidden` (display:none) when its text is set, and then it is shown. On VoiceOver this pattern is often not announced, and an identical repeated message is never re-announced. Not verified with a real screen reader; the fix is in DES-13.
- **iOS rendering:** I can't see how iOS Safari draws the native checkbox, radio and date input under `accent-color`, or how `status-bar-style=default` looks in dark standalone mode, without a device.
- **Android dark-mode splash:** I could not check whether the light `background_color` flashes on the splash screen in dark mode.

```json
[
{"id":"DES-1","severity":"P1","title":"Toast covers controls (Add option, Next, Option 2, composer) and wraps into a narrow 3-4 line block","file":"public/css/app.css","line":363,"repro_steps":"390x844: Quick Dump a note; on step 1 the toast covers Add option (audit/design/shots/light-390-quickdump-toast.png). 375x667 covers Option 2 + Add option (light-375-toast-capture.png); 430 covers Next (pass1.json light-430.toast-capture); Ask error toast covers composer (light-390-toast-composer.png).","suggested_fix":".toast{left:1rem;right:1rem;margin-inline:auto;width:fit-content;max-width:min(28rem,calc(100vw - 2rem));transform:none;top:calc(var(--safe-top)+3.75rem);bottom:auto;pointer-events:none}; turn the Quick Dump toast into an inline note; drop the offline toast (banner already says it).","evidence":"audit/design/scripts/pass1.json and pass2.json toast overlap lists; screenshots named; width 195px at 390 because left:50% shrink-to-fit."},
{"id":"DES-2","severity":"P1","title":"Redundant 'Locked.' toast on a screen that already confirms the lock","file":"public/js/decision.js","line":457,"repro_steps":"Lock a complete draft: Locked screen shows 'It's on the record' note + red lock stamp and a 'Locked.' toast that covers the record (light-375-locked-just-toast.png) and persists onto the Log after Back (light-390-toast-persists-on-log.png).","suggested_fix":"Delete toast(\"Locked.\"); focus the just-locked note (tabindex=-1) or give it role=status.","evidence":"pass2.json: toast_after_back='Locked.' in all 8 viewport/scheme combos; screenshots."},
{"id":"DES-3","severity":"P1","title":"'Keep private' and 'Use Gemini' are bare 22px browser checkboxes; spec an accessible switch","file":"public/js/decision.js","line":296,"repro_steps":"New decision / draft Privacy / Settings: native checkbox at the row's right (light-390-new-dump.png, light-390-settings.png); dark focus ring invisible on cream box (kb-dark-1280-toggle-focus.png). Also log.js:116, wisdom.js:72, app.css:170.","suggested_fix":"input[type=checkbox][role=switch].switch styled as 52x32 track with thumb, On/Off text via .switch-state::after, 44px label row, red focus ring (outline-offset 3px), pencil off border (4.89:1 light/6.64:1 dark), ink on track 13.93/14.93:1, forced-colors fallback; full CSS in audit/design.md DES-3.","evidence":"pass1.json '(visual) input#private-toggle box 22x22 inside 338x79 label' at all widths; screenshots."},
{"id":"DES-4","severity":"P1","title":"Focus falls to <body> after route changes, review-tab activation, lock and option removal","file":"public/js/main.js","line":43,"repro_steps":"Keyboard: Enter on a Log entry, the Ask tab, a Review tab, the remove-option x, or lock a draft -> document.activeElement is BODY (kb.json *-flows; pass2.json focus_after_lock).","suggested_fix":"After view render in route(): focus the first h2 (tabindex=-1) or <main>; on option removal focus the previous input; set document.title per screen.","evidence":"audit/design/scripts/kb.json after_enter_on_entry/after_tabbar_ask/tab_enter_reflect/after_remove_option = BODY."},
{"id":"DES-5","severity":"P1","title":"Focused elements hidden under the fixed tab bar/top bar (WCAG 2.4.11)","file":"public/css/app.css","line":48,"repro_steps":"Settings at 1280x800, Tab to 'Sign out of this phone': 99% covered by the tab bar (audit/design/shots/kb-light-1280-settings-08.png). 390: 'Use Gemini' 100% under the top bar when tabbing round.","suggested_fix":"html{scroll-padding-top:calc(var(--safe-top)+4rem);scroll-padding-bottom:calc(var(--tabbar-h)+var(--safe-bottom)+1rem)} plus a composer-aware value on Ask.","evidence":"kb.json obscured: ['.tabbar covers 99%'], ['.topbar covers 100%']."},
{"id":"DES-6","severity":"P1","title":"Text field borders 1.44:1 (light) / 1.31:1 (dark), below WCAG 1.4.11 3:1","file":"public/css/app.css","line":151,"repro_steps":"Inputs use border var(--rule) #C9D6CB on #F8FBF7 (light), #33343C on #1F2026 (dark); see dark-390-toast-capture.png.","suggested_fix":"New --field-border token: light #6F7D73 (4.15:1), dark #7C776D (3.65:1) or #827D72 with the proposed palette (3.70:1); keep --rule for hairlines.","evidence":"audit/design/scripts/contrast.py output."},
{"id":"DES-7","severity":"P1","title":"Review tabs use role=tablist without the tab pattern (no arrows, no roving tabindex, no ids, focus lost)","file":"public/js/decision.js","line":529,"repro_steps":"Reviewed decision -> focus Audit tab -> ArrowLeft: nothing; all 3 tabs in Tab order; panel lacks aria-labelledby; Enter re-renders and focus goes to BODY.","suggested_fix":"Make it <nav aria-label='Review sections'> with links + aria-current=page (they are routes), or implement full WAI-ARIA tabs (ids, tabindex 0/-1, arrow/Home/End, aria-labelledby, keep focus).","evidence":"kb.json tablist_arrowleft, tab_attrs (id '', tabindex null), tabpanel_attrs (labelledby null)."},
{"id":"DES-8","severity":"P1","title":"Segmented-control focus ring clipped by overflow:hidden; near-invisible on the selected (ink) segment","file":"public/css/app.css","line":179,"repro_steps":"Ask: Tab to the selected 'Balanced' tier (kb-light-1280-segmented-focus.png, kb-dark-1280-segmented-focus.png). kb.json flags clip=segmented on step buttons, review tabs, tiers, mode buttons.","suggested_fix":".segmented > button:focus-visible{outline:2.5px solid var(--margin);outline-offset:-5px;border-radius:6px}; use the red ring on all ink-filled controls.","evidence":"kb.json clip=segmented; screenshots."},
{"id":"DES-9","severity":"P1","title":"Desktop 1280: margin line, top-bar actions and tab bar sit at the window edges, detached from the centred column; sheet glued to bottom","file":"public/css/app.css","line":60,"repro_steps":"1280x800: margin line at x=52 while text starts at x=384; tab items at x=213/640/1066; back/+ at x=32/1226 (light-1280-log.png, light-1280-signin.png, light-1280-lock-sheet.png).","suggested_fix":"@media(min-width:48rem){.margin-rule{left:calc(max(0px,50% - 20rem) + var(--gutter) - .75rem)} .topbar{padding-inline:max(var(--pad),calc(50% - 20rem))} .tabbar{left:50%;right:auto;width:min(40rem,100%);transform:translateX(-50%)} dialog.sheet{margin:auto;max-width:28rem;border-radius:16px}}","evidence":"empty-audit.json marginX [52,53.5] at 1280; screenshots."},
{"id":"DES-10","severity":"P1","title":"Select has no dropdown chevron; <summary> disclosures have no marker","file":"public/css/app.css","line":147,"repro_steps":"Settings: 'Default model' select looks like a text field; 'Models' and draft 'Your original note' have no triangle (light-390-settings.png). pass2.json select_bg none/none; summary display flex (app.css:254).","suggested_fix":"Chevron background (data: SVG allowed by CSP) + padding-right on select; summary{list-style:none} with a rotating ::after chevron, open state rotated.","evidence":"pass2.json; screenshots."},
{"id":"DES-11","severity":"P1","title":"Offline banner is a heavy sticky 3-line block that hides form fields, shown together with a duplicate toast","file":"public/css/app.css","line":231,"repro_steps":"Go offline in a draft: the 83px ink banner sticks under the top bar over the textarea (light-390-offline-draft.png); offline toast repeats it (light-390-offline-log.png; main.js:144).","suggested_fix":".banner{position:static;background:var(--margin-soft);color:var(--ink);border-left:3px solid var(--margin)}; shorter copy; remove offline toast.","evidence":"screenshots."},
{"id":"DES-12","severity":"P2","title":"Dark mode: cool #16171B paper vs warm ink and large cream fills are harsh; propose warm charcoal palette","file":"public/css/app.css","line":32,"repro_steps":"dark-1280-completed-audit.png (cream quadrant cell), dark-390-toast-capture.png (cream toast).","suggested_fix":"paper #1E1D1A, raised #272622, rule #3D3B36, field-border #827D72, ink #E4DFD3, ink-soft #B3AC9E, pencil #A19A8C, margin #E08A7E, on-margin #1E1D1A, held #8FC6A3 (ink/paper 12.68, ink-soft/raised 6.72, pencil/raised 5.42, margin/raised 5.85, on-margin/margin 6.51, all >=4.5); dark toast on raised; quadrant 'here' cell #3A3730 with red inset border.","evidence":"audit/design/scripts/contrast.py output (table in audit/design.md)."},
{"id":"DES-13","severity":"P2","title":"Error toasts are role=status (not alert) and toasts persist across route changes","file":"public/js/util.js","line":61,"repro_steps":"toast(msg,true) only toggles .is-error; 'Locked.' still visible on the Log after Back (light-390-toast-persists-on-log.png).","suggested_fix":"Separate role=status and role=alert regions, always rendered (visually hidden when empty); clear toast in frame() unless persist:true.","evidence":"code; screenshot; pass2.json toast_after_back."},
{"id":"DES-14","severity":"P2","title":"'Private' tag lock icon renders 0x0","file":"public/css/app.css","line":223,"repro_steps":"Log -> private draft shows 'Private' with no icon (light-390-log.png); .private-tag svg rect = 0x0.","suggested_fix":".private-tag svg{width:.9rem;height:.9rem;flex:none}","evidence":"audit/design/scripts/p_priv.py output [[0, 0, 'block']]."},
{"id":"DES-15","severity":"P2","title":"Very long titles take 7 lines in the Log (no clamp)","file":"public/css/app.css","line":208,"repro_steps":"200-char title in the Log at 390 (light-390-log-full.png).","suggested_fix":".entry-title{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}","evidence":"screenshot."},
{"id":"DES-16","severity":"P2","title":"Draft step 'Judging' accessible name doesn't contain its visible text (axe serious, WCAG 2.5.3)","file":"public/js/decision.js","line":184,"repro_steps":"axe on draft screens: label-content-name-mismatch on button[data-step='2'].","suggested_fix":"aria-label 'Step 3: Judging, how you'll judge it' (+', done').","evidence":"audit/design/scripts/axe.json light/dark draft-step1 and draft-step3-private."},
{"id":"DES-17","severity":"P2","title":"Sign-in screen has no <main> landmark (axe moderate)","file":"public/js/main.js","line":64,"repro_steps":"axe on signed-out page: landmark-one-main, region (4 nodes).","suggested_fix":"Render the sign-in wrapper as <main class='signin'>.","evidence":"axe.json light-signin/dark-signin."},
{"id":"DES-18","severity":"P2","title":"Model placeholders show the active model in browser grey: 4.42:1 light, 3.53:1 dark","file":"public/js/wisdom.js","line":89,"repro_steps":"Settings -> Models: ::placeholder computed rgb(117,117,117) in both schemes.","suggested_fix":"::placeholder{color:var(--pencil);opacity:1} (5.28:1 light, 6.02:1 dark).","evidence":"pass2.json placeholder/placeholder_dark; contrast.py."},
{"id":"DES-19","severity":"P2","title":"Log/Wisdom dates use the UTC day while detail screens use local time (Dec 20 vs Dec 19)","file":"public/js/log.js","line":33,"repro_steps":"In UTC-5, lock at 9:22 PM: Log says 'Locked Dec 20, 2026' (light-390-log-full.png), Locked screen 'Dec 19, 2026, 9:22 PM' (light-390-locked.png). Also log.js:38, wisdom.js:46.","suggested_fix":"Format new Date(iso) with Intl date-only options instead of iso.slice(0,10).","evidence":"screenshots."},
{"id":"DES-20","severity":"P2","title":"No hover states on desktop; quiet/danger buttons indented 18px from the column edge","file":"public/css/app.css","line":118,"repro_steps":"No :hover rule in app.css; 'Delete draft', 'Lessons from similar decisions', 'Sign out' start 18px right of other content (light-390-draft-step3-full.png).","suggested_fix":"@media(hover:hover){...hover rules...}; .btn-quiet,.btn-danger{padding-inline:0;justify-content:flex-start}","evidence":"grep; screenshots."},
{"id":"DES-21","severity":"P2","title":"Segment dividers removed by selector specificity","file":"public/css/app.css","line":181,"repro_steps":"Unselected neighbours have no divider: 'Original Reflect' (light-390-completed-audit-full.png), 'Held Didn't hold' (light-390-review-reflect-full.png).","suggested_fix":".segmented > :is(button,label) + :is(button,label){border-left:1.5px solid var(--ink)}","evidence":"screenshots; .segmented button{border:0} (0,1,1) beats .segmented > * + * (0,1,0)."},
{"id":"DES-22","severity":"P2","title":"Sheet focus order is the reverse of its visual order (column-reverse)","file":"public/css/app.css","line":362,"repro_steps":"Open Delete draft sheet: focus starts on Cancel (bottom), Tab goes up to Delete (kb.json sheet_initial_focus/sheet_tab1; kb-light-1280-sheet-focus.png).","suggested_fix":"flex-direction:column, primary first in DOM, autofocus on Cancel.","evidence":"kb.json."},
{"id":"DES-23","severity":"P2","title":"Manifest: no maskable icon (grid corners outside safe zone), no id, light-only colours, 180px icon instead of 192","file":"public/manifest.webmanifest","line":10,"repro_steps":"CDP Page.getAppManifest errors [] (ok), getAppId recommends id '/'; icon safe-zone overlay audit/design/shots/icon-512-maskable-safezone.png.","suggested_fix":"Add id '/', icon-192.png, icon-maskable-512.png (grid ~70%, centred, purpose maskable); consider status-bar-style black-translucent on iOS (unverified).","evidence":"audit/design/scripts/p_manifest.py output; Pillow sizes 180x180/512x512 RGB."},
{"id":"DES-24","severity":"P2","title":"Error screen link uses browser default colour (purple/blue in dark), no back button","file":"public/js/main.js","line":121,"repro_steps":"Open #/d/00000000-0000-4000-8000-000000000000 (dark-390-error-state.png).","suggested_fix":"a{color:var(--ink);text-underline-offset:3px}; pass left: backLink() to the error frame.","evidence":"screenshot."},
{"id":"DES-25","severity":"P2","title":"Gemini test result list shows double markers (bullet + check)","file":"public/js/wisdom.js","line":166,"repro_steps":"Settings -> Test Gemini & list models (light-390-settings-test-gemini-full.png).","suggested_fix":"list-style:none;padding-left:0 on the result list.","evidence":"screenshot."}
]
```
