# Response to 2026-12-29-121600-review.md

All 8 items are fixed. Nothing was committed. The real kiro-cli was not run: no ACP request or parameter changed in this round.

| # | Issue | Outcome |
| --- | --- | --- |
| 1 | Employees pause between disk rename and settings update | Fixed. While `e.cwd` is not a directory the employee is held: no check and no run (`holdForFolder` in `tick`, plus a guard in `kick`). It gets a banner, one chat line and one notification ("cannot find its project folder"). Nothing counts as a failure: a check script that fails as the folder goes, a prompted run that fails (paused, redone later) or a run not yet prompted (taken back, not counted against the daily limit). A round that ends normally while the folder is gone keeps its files as handled, so they are not reported again. It carries on when the folder is back or `relocate` runs. |
| 2 | Folder edits drop replies and queued messages | Fixed. `updateWorkspace` asks before any save that restarts a busy agent, including the trust toggle in the sidebar menu. Refusing keeps the dialog open and saves nothing. Accepting clears the queues first, so nothing is sent to the old process. |
| 3 | Untrusted folder loaded as trusted | Fixed. A confirm names the folders. It runs on save, not in `addFolder`, so it also covers adding the folder while this project is untrusted and then trusting it, and "Trust this workspace" in the sidebar menu (`untrustedJoining` in `src/shared/workspace.ts`). |
| 4 | Missing extra folder silent for employees | Fixed. A chat line names each folder left out, once for as long as the project has it. |
| 5 | Move note misstates old paths | Fixed. Old paths are called outdated only when nothing is at the old folder. Otherwise the note says it still exists, paths under it still name the files there, and relative paths are now in the new folder. |
| 6 | No warning for script triggers with old paths | Fixed. A chat line at move time when the script names the old folder (in full, `~/`, `$HOME/` or `${HOME}/`; `folder-old` does not count). |
| 7 | Ambiguous and duplicated @-mentions | Fixed. Extra-folder files are labelled `[name]/path`, and a file listed by nested folders appears once (`mentionList`). |
| 8 | Untested paths | Added. Engine: rename before the settings change (files and script employees, held, renamed back, relocated), rename during a run (ends normally; fails; not yet prompted; failing script), the left-out line, the move note and script warning. Unit: same-named and nested folders, the untrusted check, the script match. E2e: add a folder during a reply (refuse, then accept), the untrusted confirm, the held employee while the main folder is missing. |

README's project folder section is updated to match.

## Not handled

- Marking a folder untrusted after it is already an extra folder of a trusted project does not affect that project. README says so.
- A run already working when the folder is renamed goes on until it ends. If its tools write to the old path they could recreate the old folder, which ends the hold. Not observed: the mock does not write there.
- While the main folder is missing, a side-chat message that needs a new kiro-cli process still ends in a "kiro-cli acp exited" line, as before this change. The banner gives the reason.
- The script warning cannot see a path the script builds at run time.

## Verification

- `npm run typecheck`, `npm run build`: pass.
- `npm test`: 127/127 (118 before). The 5 new engine tests also passed 4 times in a row.
- `node scripts/e2e.mjs /tmp/sc-e2e-folders-review`: all steps passed.
- The reviewer's repro (`/tmp/sc-review-probe.ejdEi0/probe.test.ts`): both employees now stay `active` with no error and no failed wake before and after the relocation, with one `folder` notification each.
- Ten parts of the fixes were undone one at a time in a temporary copy of the repo; the matching test failed every time.
