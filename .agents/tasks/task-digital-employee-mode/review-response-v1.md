# Response to 2026-12-25-183749-review.md

All 15 items are fixed, documented or covered. Nothing was committed.

| # | Issue | Outcome |
| --- | --- | --- |
| 1 | Files reprocessed after a mid-run revision | Fixed. The baseline is compared by what is watched. A revision confirmed while a run is still starting had the same bug (it dropped the snapshot); that run is now withdrawn and started again under the new card. |
| 2 | Old run's finish closes the new card | Fixed. `finish_task` counts only if the run was set up for the current card. Cost: a worker that heard the change and then finished runs one more round. |
| 3 | Check script runs in untrusted workspaces | Fixed. Trust is checked before every script run; the employee pauses. |
| 4 | Deny rules do not cover scripts | Fixed by a script-specific notice on the card and in the README. Not sandboxed: `sandbox-exec` is deprecated and macOS only, and restricting writes or network changes what scripts can do. That is a product decision. |
| 5 | MCP sign-in never surfaces | Fixed. `openExternalUrl` is declared, but that alone is not enough: the kiro 3.13.0 bundle only sends it mid-session or on re-auth. A server that needs sign-in at connect shows up as `failedAuthorization` in `_kiro/mcp/status`, so both are handled. One chat line and notification per server until it connects. |
| 6 | Computer control not revoked mid-run | Fixed. The run is cancelled at once and restarted without the computer server. |
| 7 | Computer control carries into new tasks | Fixed. Cards for done or stopped employees start from the defaults. |
| 8 | Concurrent computer control | Fixed. One computer-use run at a time; the other employee shows as queued with the reason. |
| 9 | Confirm can apply an unread card | Fixed. IPC requires `proposalRev` and a mismatch is rejected. Start is also disabled for 1s on a replacement card, because the number alone does not help once the window has re-rendered. |
| 10 | Front session reads any path | Fixed. `fs_read` is accepted only inside the workspace, symlinks resolved, `..` refused. Residual: the `read-only-shell` preset (kept, per the spec) still runs kiro's allow list (git, npm, docker, kubectl queries) without asking. |
| 11 | Model can lift a daily cap | Fixed. `control_task` resume is refused after a limit pause, with a chat line pointing to Resume. |
| 12 | Credit cap ignores in-run spend | Documented on the card and in the README. No mid-run enforcement: the app only learns a turn's credits when it ends. |
| 13 | Silent watch failures | Fixed. Missing, unreadable and over-cap paths are shown (banner, Activity, chat line, notification), once per problem and card. Unreadable files are no longer treated as removed. |
| 14 | History replayed on every wake | Buffer capped at 20,000 updates; updates go only to windows showing the work log. Sessions are not rotated: the agreed design resumes the same session, and kiro 3.13.0 compacts it at 80% context (`autoCompactionThreshold` default in its bundle). |
| 15 | Missing tests | Added for each fix, including mode change mid-run, revision during a files run, and trust withdrawn under a script trigger. |

## Verification

- `npm run typecheck`, `npm run build`: pass.
- `npm test`: 74/74.
- `node scripts/e2e.mjs`: passes in dark and light themes. It now also checks that a confirm without a revision is rejected, the small window receives no work session updates, the script notice, and the missing-folder warning.
- Each fix was undone one at a time in a copy of the repo; its test failed every time.
- The review's `/tmp/sc-review-repro` harness now shows A to D fixed.
- The mock now asks for a sign-in page only if the client declared `openExternalUrl`, and reports an unauthorized MCP server to employee sessions only with `MOCK_MCP_SIGNIN=1`.

Still unverified (no paid turns): steering, cancel, approvals, read-consent paths and sign-in against the real kiro-cli; real macOS notifications (stubbed in e2e).
