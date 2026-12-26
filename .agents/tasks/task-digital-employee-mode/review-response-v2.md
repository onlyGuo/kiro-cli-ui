# Response to 2026-12-25-194145-review.md

All 7 items are fixed and tested. Nothing was committed.

| # | Issue | Outcome |
| --- | --- | --- |
| 1 | Changed watch discards waiting work | Fixed (`confirm`, `carryOver`). A revision of an active or paused employee no longer clears pending reasons or re-baselines. Files still watched keep their last handled state, compared by resolved path; newly watched files start as they are. |
| 2 | Withdrawn run loses its reasons | Fixed by 1. |
| 3 | Cut-off turns count as done | Fixed. `max_turn_requests` and `max_tokens` keep the reasons and baseline, record "Cut short" with a chat line, and continue after `continueDelayMs`, bounded by `maxContinuations`. A continuous task resets the count after a normal round. `ask_user`, or `finish_task` under the current card, still counts. |
| 4 | Set-aside finish may never be retried | Fixed. A continuous card with `endsWhen` gets a pending reason. Without `endsWhen`, `finish_task` is not offered, so there is nothing to retry. |
| 5 | Running round ignores a trust change | Fixed. The run is cancelled without waiting for the step, approvals are refused meanwhile, a running check script is killed and a starting run never prompts. The side chat's process restarts with the new trust, as chat tabs do. |
| 6 | Sign-in notice points to Settings | Fixed in the chat line, notification, zh strings and README: the MCP servers panel of a chat in that workspace. |
| 7 | Missing tests | 15 added (89 total), covering changed paths or script while paused, idle, starting and working, both stop reasons, the set-aside finish and trust withdrawal. |

## Choices beyond the review's suggestion

- **Dropped paths.** Keeping old entries only for paths still watched would still lose a paused or starting run's files when the new card drops their folder. Those changes are named in a wake reason instead, also when the card stops watching files. Cost: narrowing a watch can hand the worker changes under the old scope once.
- **Script still running at confirm.** It was killed, which loses an event it had already consumed. It now finishes and its output counts.
- **Cut-off rounds.** An input file the worker edited before the limit is handed over again. Files it wrote itself are not.

## Verification

- `npm run typecheck`, `npm run build`: pass.
- `npm test`: 89/89 (88/88 also with all 8 cores busy, before the last test was added).
- `node scripts/e2e.mjs`: passes in dark and light themes. The new Chinese strings were also screenshotted at full and small-window width against the mock.
- 19 parts of the fixes were undone one at a time in a copy of the repo, and a test failed each time. Two guards have no test of their own because the tick covers the same case: refusing approvals in an untrusted workspace, and the trust check just before prompting.
- The v2 reproductions E, F and G now hand the work over. I now gets another round (the mock does not call `finish_task` for that wording of the end condition). H as written times out because it waits for outcome `ok`; a copy that accepts `cut-off` shows the reasons kept and retried. The v1 reproductions A to D still behave as fixed.

## Limits

- If a revision drops a path while a run is working and the app quits before that run ends, the relaunch does not name that run's files. The resumed session still has them from its first prompt.
- Real kiro-cli stop reasons at its limits, steering, cancel, approvals and sign-in are still only exercised against the mock (no paid turns).
