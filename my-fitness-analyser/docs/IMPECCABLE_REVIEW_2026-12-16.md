Method: dual-agent (A: /root/design_critique · B: /root/evidence)

# My Fitness Analyser | Impeccable design review
16 December 2026 · Baseline 7131f19 · Signed-in product and entry screens

## Verdict

The strongest visual identity in this app is the training data itself. Training gives the run name, three figures and an action real prominence. Workouts gives the biggest area to a barbell illustration and repeats the date and session type above the first movement. In the 390 × 844 two-session example, the first exercise starts around y=820. The athlete can see a picture of a weight before they can see how much to lift.

Use the same visual grammar as the activity record. Give the selected workout a clear name, put its prescription and progress together, and use the saved sets as the visual record of the day. Keep the calendar and the session side by side on wide screens. On a phone, let the list of movements do most of the work.

**Preserve** the condensed type and tabular figures, direct access to any exercise, and the native sheet with its reachable bottom controls. The run check-in is an especially good precedent for explaining a scale and distinguishing an unanswered question. The illustrated weights do have character, but the generic waves on runs and rest days offer little context.

## Design health

| Nielsen heuristic | /4 | Evidence |
|---|---:|---|
| Visibility of system status | 2 | A finished session with one of eleven sets checked is labelled Done. Draft status sits below the fold. |
| Match to the real world | 3 | Reps and seconds change with the movement. BW is unexplained and some assisted variants say Load. |
| Control and freedom | 2 | Direct jumps and reopen work. Ordinary drafts cannot be deliberately discarded. |
| Consistency | 2 | Workouts, Workout plan and Log strength session have overlapping meanings. |
| Error prevention | 2 | Import has preview. An empty session can also be finished without a warning. |
| Recognition | 3 | Prescriptions and recent sets help. Calendar dots and the date picker need interpretation. |
| Flexibility and efficiency | 3 | Copy and direct entry save taps. Reopening a draft can take the user to a different exercise. |
| Visual economy | 3 | Clear type scale. The hero and optional review fields use space needed for sets. |
| Error recovery | 2 | Effort errors give a range. The distance and minutes error leaves the field ambiguous. |
| Contextual help | 3 | Cues and equipment are available. Local draft and saved log semantics need explanation. |
| **Total** | **25/40** | **Acceptable** |

## Use cases across the application

| Surface and task | Friction observed | Intended resolution or guardrail |
|---|---|---|
| Sign in, create or recover an account, use a provider | Sign-in has a clear primary action. Invitation text can imply registration is unavailable even when enabled. | Adapt copy to the available methods. Preserve password visibility, errors and safe return path. |
| Training, orient after opening | The standalone workout button adds a third line under the heading. The latest run and planned workout have different purposes. | Make planned work a direct destination from anywhere. Keep the most recent recorded session easy to find. |
| Sessions, browse and import | Workout plan sits between title and count. Add an activity opens connection settings. Other workouts sounds like the plan. | Group count with title. Name the import action precisely. Keep time and activity filters local. |
| Progress, change time or activity | Four links wrap unevenly before a second group of filters. An empty month pushes the first result low. | Compact navigation and align filters. Keep recorded distance distinct from planned distance and unknown days distinct from zero. |
| Journal, weigh in or log a gym summary | Local empty data repeats the import invitation. A quick strength summary and a planned set log are separate records. | Explain which action saves a summary. Link to the plan. Avoid duplicate prompts. |
| Account, connect, import, set goals, adjust privacy and export | The two-column index is easy to scan. Account backup and workout backup may be confused. | Keep sensitive settings grouped. Explain the scope of the plan backup by its control. Preserve sign-out and privacy behaviour. |
| Activity detail, replay or check in | The actual activity and its effort, time and map are strong. A fixed second navigation dock could obscure details. | Preserve playback space, check-in controls, chart semantics and motion settings. |
| First plan, replacement, backup | Plan management mixes export, guidance and import. Review can be reached with no file selected. | Give empty state one import action. Separate guidance and backup from replacement. Validate input and show effect before committing. |
| Navigate weeks, jump to today, select a second session | Multiple controls for the week, unexplained dots, optional sessions in denominator and duplicated rows compete. | Label the week selector, make activity and completion legible, distinguish optional work, handle no-session days. |
| Lift, add sets, compare previous, copy, check, leave notes | Unchecked ticks resemble completed ones. Prior entries run together. Exercise and session notes compete. | Use empty boxes for untouched sets. Associate units, last performance and technique with the exercise. Distinguish copy from completion. |
| Run, conditioning, recovery | Extra fields such as sauna crowd basic effort and time. | Show planned ceiling and instructions before starting. Keep actual effort, distance and time separate. Allow a recovery note without requiring exercise. |
| Pause, lose connection, return or meet a conflicting save | A local draft survives but the day and movement are forgotten. Device storage can fail. | Resume the edited movement. Never overwrite a newer log implicitly. Explain unsaved state and provide discard. |
| Review, finish early, reopen | Checked sets, recorded values and finished sessions are conflated. | Make partial completion explicit, keep missing sets untouched and retain a reversible finish. |

## Five priority issues

1. **P1 · Completion and errors** — prototypes/workouts.js 158–210. Entering 25 kg and 8 reps then advancing yielded zero checked sets. In the fixture, one checked set out of eleven could still mean Done. Show entered and checked separately. Warn before a partial finish and identify the failing input on validation (WCAG 3.3.1). Use `$impeccable harden`.
2. **P1 · Interruption** — workouts.js 42, 126–144, 290. Closing Monday exercise three reopened exercise one. Reload selected Wednesday. Track the draft location per athlete, surface a dated return action and allow discard without touching the server record. Use `$impeccable harden`.
3. **P1 · Keyboard continuity** — workouts.js 96–103, 158–191. Next moved focus to the document body. Tab restarted at Close. Announce the new exercise and keep focus at the relevant row after edits (WCAG 2.4.3). Use `$impeccable adapt`.
4. **P2 · Wayfinding** — training.js 58, 63, journal-view.js 6 and navigation.js setPage. The highlighted Training link navigates away from Workouts. Give Workouts its own location and distinguish summaries from planned lifts. Use `$impeccable clarify`.
5. **P2 · Hierarchy** — workouts.js 53–94 and 158–191, workouts.css .wk-hero. The full day rarely fits in the first viewport. Five review fields precede the first movement. Put prescriptions, progress and exceptions first. Use `$impeccable distill` and `$impeccable layout`.

## Attention and confidence

Cognitive load was moderate. Three of eight checks fell short — chunking, choice count and working memory. Grouping, hierarchy, single focus, stepwise entry and progressive disclosure generally worked. Five top destinations, seven dates, eight agenda rows, seven to nine exercise links and ten effort values are each more than four choices. Dates and effort benefit from a familiar sequence. Collapse infrequent options before hiding any of those choices.

The high point is recording a set quickly. The low point comes after a break when the athlete must remember where they were. Finish needs to leave the athlete confident about what was saved. A one-handed lifter needs a predictable way back. A keyboard user needs the next task to receive focus. A newcomer needs a blank set to look blank and an optional run to feel optional.

## Technical audit

**13/20 · Acceptable.** Accessibility 2/4 (focus and announcements), performance 3/4 (lazy routes, synchronous draft writes), theming 3/4 (shared tokens with bespoke hero colours), responsive design 3/4 (no standard overflow, some enlarged text issues), implementation integrity 2/4 (partial records and continuity). Eight grouped findings — P0 none, P1 three, P2 four and P3 one. In addition to the five above:

- **P2 · Reflow** — workouts.css .wk-actions and .wk-days. At 200% text on a 390px screen Finish splits inside the word. At 320px, dates measure 39 × 84. Some Progress and Sessions controls are 42–43px wide. These clear the WCAG 2.5.8 size threshold but miss the 44px house target. Wrap actions intact and test narrow and magnified layouts. Use `$impeccable adapt`.
- **P2 · Responsiveness while typing** — workouts.js 142, 237–244. The route loaded about 688 KB and 332 DOM elements locally. Every keystroke serialises the draft and its base. No delay was measured. Preserve immediate recoverability and profile before introducing delayed writes. Use `$impeccable optimize` if needed.
- **P3 · Theme and small type** — workouts.css and workouts.js 25–31 contain bespoke gradients and hard-coded colours. Journal has 11px text. Reuse roles and legible secondary type. Check singular labels, including the observed “1 sets logged”. Use `$impeccable polish`.

### Evidence and limits

Independent design review preceded detector synthesis. Chrome viewport checks included 320, 390 and 1440px, synthetic touch, keyboard and enlarged type. The main review used a local QA library and mock profile and sign-in options. Hosted-only actions, real Garmin synchronisation and physical iOS were outside this baseline. No production data was written.

Impeccable CLI found no flags in workouts.js and 19 across prototypes (15 warnings and four advisories). Six side tabs (app.css 3, coaching.css 1, journal-capture.css 42, journal.css 5, training.css 11 twice), five gradient text flags (field-notes.css 60, journal.css 1, training.css 6 and both HTML entry pages), three grids (field-notes.css 209 and both entry pages), two glows (both entry pages), one stripe (shell.html) and Studio font and tiny text flags (studio.css and studio.html). Linked styles appear more than once. Error and save borders communicate state, stripes guide chart reading, and the Studio type preference concerns an internal tool. These counts are signals, not 19 defects.

The isolated browser detector found no flags in Workouts, Training, Sessions or Account retry. It flagged an orphan month on Progress, small text and two orphan words in Journal. The normal security policy blocked the overlay, so the detector ran in an isolated test browser with external calls and writes blocked. No user-visible overlay remains. Focus loss and false confidence in completion surfaced in manual interaction even though the static workout scan was clear.

### Order of work and acceptance

Harden draft and finish behaviour, adapt keyboard and text scaling, clarify navigation, distil the workout and review hierarchy, then polish the system. Verify the first three movements at 390px, a second session on the same day, safe interruption on a different date, partial and full finishes, failed validation, guide, backup and restore, routes and reduced motion in Chromium and WebKit. Check that changes preserve plan IDs and separate imported activities, journal summaries and planned logs.

Two decisions shape the redesign. How much of the exercise list should the athlete see before opening a set? Should completion of a partial session be possible with a clearly labelled confirmation?
