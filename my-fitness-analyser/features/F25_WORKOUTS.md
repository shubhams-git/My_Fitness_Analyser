# F25 · Workouts

16 December 2026. The primary Workouts tab links to /training?view=workouts.
An athlete can import a Stride v1 plan, preview a Stride full backup, select any day, log actual sets, note changes and review a session after reloading.

## Design

Use the Field Notes canvas #080E16 and surface #111C29 with #F2F7FC text, #FFAE89 strength and #91DCFA aerobic indicators. Barlow Condensed for workout titles, Manrope for controls. Keep the seven-day calendar above the selected workout on phones. Expand the week list in place. On desktop put that list beside the session. Use activity symbols for the week and a compact type-led prescription. Session rows show planned targets, checked counts and any recorded values. Use a native dialog with scrollable content, safe-area actions, numeric keyboards and a full-page scroll fallback in landscape. The sheet shows one exercise at a time with its last logged values, set checks, an optional note and session review.

## Revision after the [Impeccable review](../docs/IMPECCABLE_REVIEW_2026-12-16.md)

A draft saves the last editing position and a timestamp locally. Opening another day surfaces the latest matching draft for the active member. Discard needs confirmation. Copying previous sets only fills untouched rows. Checking a set is explicit. The review lists exceptions before summary fields, labels missing values and requires confirmation to finish with unchecked sets. Existing completed logs with unchecked rows are shown as partial without changing them. Opening and editing a saved session remains supported.

Check empty state, plan preview, double days, resume after reload, draft conflicts and discard, partial finish and reopen, recovery notes, exported backup, keyboard focus and 200% text. Exercise the week picker and preserve a focused heading when selecting an agenda entry.

## Data and verification

Private API uses verified membership, same-origin writes, owner-folder RLS and append-only JSON snapshots in fitness-private. Exclusive version names reject conflicting saves. Local development writes workouts.json beside the local library. Input drafts are browser-local and cleared on logout. Save and finish persist through the server. No AI sharing, public asset containing a plan, automatic Garmin match or duplicate Journal entry. Plan updates preserve matching log IDs. Unmatched history survives in the dedicated workout backup. Stride backup imports plan and logs only. Max snapshot 3 MB.

Run node --test tests/workouts.test.mjs for validation, imported drafts, concurrent writes, isolation and local durability. Exercise file selection, approval, a Friday with two sessions, draft recovery, set copy, logging, note edit, invalid effort, last week and rotation on a disposable library. WebKit on Windows is not an iPhone. A real signed-in member should verify the first save on physical Safari.
