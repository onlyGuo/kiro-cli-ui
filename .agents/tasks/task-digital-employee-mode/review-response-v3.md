# Response to 2026-12-25-212024-review.md

All 4 items are fixed and tested. Nothing was committed.

| # | Issue | Outcome |
| --- | --- | --- |
| 1 | Batches over 20 files partly skipped | Fixed. The wake prompt names every file it is given, up to 500 (`LIST_CAP`). The baseline advances only for those, and the rest follow in the next round, after `minSeconds` rather than at the next check. Changes under dropped paths are now a stored queue of lines (`internal.dropped`, filled by `carryOver` and `requeue`); lines leave it only when a round that was given them is done, so they survive a pause, failure or relaunch. The wake history and status line keep the 20-name form. |
| 2 | Apply keeps the daily limit | Fixed. `confirm` resets today's counters after a limit pause, as Resume does. The "only Resume" wording in the chat line, the front session's status text and the README is updated. |
| 3 | Waiting files take a second round | Fixed. Confirming a live files card over a files card adds `FILES_CHANGED` to the pending reasons. |
| 4 | Watched content can steer the worker | Disclosed on the task card for file and script triggers, and in the README. |

## Choices beyond the review's suggestion

- **Bounded list.** An unbounded list could reach 20,000 names in one prompt, so the prompt is capped instead.
- **Finish waits for the files.** `finish_task` does not end the task while files are still to be given, as with undelivered instructions. Those rounds do not count towards the continuation limit.
- **Order.** A full round takes removals first, then the oldest modification times, so files that keep changing cannot crowd out the others.
- **Side chat scrolling (`EmployeeChat.tsx`).** The longer notice sometimes left Start below the fold (2 of 9 loads at 1320x860, 0 of 29 without the notice). The cause was older: content that grew between a scroll to the bottom and its scroll event turned following off. Now only scrolling up does.

## Verification

- `npm run typecheck`, `npm run build`: pass.
- `npm test`: 96/96 (89 before, 7 new). The new tests also pass with all 8 cores busy.
- `node scripts/e2e.mjs`: passes in dark and light themes, with new checks for the notice and for the scroll fix.
- Each part of the fixes was undone one at a time in a copy of the repo, and a test failed each time. The e2e checks also failed with the notice removed and with the old scroll handler.
- The review's probes A to C now give 25 of 25 names in one prompt, one wake after Apply, and no second limit pause.

## Limits

- The notice only informs. A further guard would be a line in the worker's rules to treat watched content as data unless the task card says otherwise. It was not added, because some tasks (a folder of requests to carry out) depend on following file contents.
- Unchanged from v2: if a revision drops a path while a run is working and the app quits before that run ends, the relaunch does not name that run's files.
- Unchanged: kiro-cli stop reasons, steering, cancel, approvals and sign-in have only run against the mock (no paid turns).
