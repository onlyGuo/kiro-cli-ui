# Response to 2026-12-28-094154-review.md

Items 1 to 4 and 6 are fixed. Item 5 needs a paid model turn and is left to the user. Nothing was committed.

| # | Issue | Outcome |
| --- | --- | --- |
| 1 | Side-chat turn cannot be stopped | Fixed. A Stop button (and Esc) shows while a reply is being written. It sends `session/cancel` for the front session, approves nothing more for that reply, and closes the process if the turn has not ended after 5 s. The task's Stop (the `stop` API path, not `stopRec`) and a trust withdrawal (the tick) cancel the reply too. |
| 2 | Cancel does not cancel the hire | Fixed. Cancel, Esc and a click outside abort the copy (`employee:cancelCreate` with a per-hire token). A fork already in flight gets 5 s to answer, so its copy can be deleted as well. Copying is limited to 60 s. If the create reply was already on its way, the window removes the new employee. |
| 3 | Stray copy after a partial failure | Fixed. On failure, cancel or timeout the copying process calls `session/delete` for every copy it made before it exits. A copy can still be left if the app quits during the copy, or if kiro-cli does not offer `session/delete`. |
| 4 | Deleted source opens a blank chat | Fixed. The header link refreshes `session/list` first and says "That session no longer exists" when the source is gone. It opens without that check if the session is already open in the window, the list fails, or the list was cut off after 10 pages. |
| 5 | No real model turn | Not fixed: a turn spends the user's credits and this task may not send `session/prompt` to the real kiro-cli. See "Still unverified". |
| 6 | Untested failure paths | Added. Engine: second fork fails, cancel with a slow and with a hung fork, timeout, shutdown during the copy. E2e: running source, Cancel in the dialog, deleted-source link. |

## Choices made for item 1

- Stop stays next to Send while text is typed. The main chat composer swaps one for the other; here the reply runs tools unasked, so Stop should not disappear.
- Pause does not cancel the reply. It pauses the task, and the chat has its own Stop.
- A message whose prompt had not gone out yet when Stop was pressed is not sent to the model. Messages typed during a reply are answered after it is stopped, as in the main chat.

The review's note on what the side chat is trusted with needs no change: it is the policy the user asked for, and the README states the risk.

## Verification

- `npm run typecheck`, `npm run build`: pass.
- `npm test`: 102/102 (99 before). New tests cover stopping during session setup, mid-reply, a turn that ignores the cancel, the task's Stop, trust withdrawal, a stop requested in the chat (its own answer is not cut off) and the copy failures above.
- Each of 11 parts of the fixes was undone one at a time in a copy of the repo; a test failed every time. One was not caught at first (the hung-fork cancel passed through the copy timeout), and the test was changed.
- `node scripts/e2e.mjs`: passes, now also covering the Stop button and Esc. One of nine runs failed at the existing step "employee sessions stay out of the sidebar and the palette" and the seven runs after it passed. The error message was cut off. The step clicks a sidebar button that only shows on hover, in a visible window, so a real pointer may explain it; not confirmed.
- Real kiro-cli 3.14.0, isolated `KIRO_HOME`, synthetic source, no prompts: the forking process deleted both of its forks, the source transcript was unchanged and still listed, and a deleted id loads with 0 messages.

## Still unverified (needs one paid turn, with the user's consent)

- How well the copies use the inherited history.
- That the refusal reason reaches the model (read from the kiro-cli bundle only).
- `session/cancel` against a running side-chat turn on the real CLI (the main chat's Stop and the worker's pause send the same notification).
