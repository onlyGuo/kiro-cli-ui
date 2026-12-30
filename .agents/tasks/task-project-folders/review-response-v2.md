# Response to 2026-12-29-130838-review.md

All 6 items are fixed. Nothing was committed. The real kiro-cli was not run: no ACP request or parameter changed in this round.

| # | Issue | Outcome |
| --- | --- | --- |
| 1 | False removals after a folder switch | Fixed. When the old folder still exists, the move is a switch to another folder, and nothing left behind counts as removed (`switchedBaseline` in manager.ts). |
| 2 | Existing files in the new folder wake the employee | Fixed, the first of the two options: on a switch the new folder's watched files form the baseline, as when a card is confirmed. A change the old folder had not handed over still counts where the new folder shows it too, so a copied folder loses nothing. A rename (old folder gone) behaves as before. README says both. |
| 3 | Own edits reported after a missing-folder round | Fixed. A round that ends while the folder is missing is applied to the files again once the folder can be read (`folderBack`), so what it wrote, edited or moved away is not reported. This works after a rename back and after choosing the new location. |
| 4 | Stale missing-folder banner while paused | Fixed. `tick` runs `folderBack` before the phase check. |
| 5 | Untrusted check matches exact paths | Fixed. `untrustedJoining` also catches a folder inside an untrusted project's main or extra folder, and a new main folder (a subfolder of an untrusted project can be chosen as one). It returns the folders being added, and the question now reads "These folders are marked untrusted, or are inside one that is: …" (zh updated, e2e check updated). |
| 6 | Folder switch untested | Added. |

## Differences from the reviewer's suggestion for item 1

The suggested filter keeps a baseline entry when the file is missing from the old folder, and keeps one when both copies exist. Switching to another checkout would then report every file with the same name as modified, and the files only the new checkout has as added. Taking the new folder as the starting state covers both, which is why items 1 and 2 are one change.

## Tests

- New engine test: switch to another checkout (same name, other content: no wake; a new file wakes), to a copy with an added, a modified and a removed file not yet handled (exactly those are reported), and to a folder without the watched path (no wake, "missing" warning).
- New engine test: a round that writes `inbox/report.md` and whose given file is moved away by the shell, ending while the folder is gone, after a rename back and after choosing the new location.
- The held-employee test now also pauses a held employee and renames the folder back.
- The `untrustedJoining` unit test covers subfolders, extra folders of the untrusted project, a sibling with a longer name and a new main folder.
- Seven parts of the fixes were undone one at a time in a temporary copy of the repo; the matching test failed every time, and the unchanged copy passed.

## Limits of the fixes

- "Old folder still there" is what tells a switch from a rename. If only the contents are moved out and the empty folder stays (or a tool recreates it), it counts as a switch: nothing is reported removed, but a file added since the last check and moved along is part of the starting state.
- The round waiting to be applied (item 3) is held in memory. If the app quits before the folder is back, its own files are reported once, as before.

## Verification

- `npm run typecheck`, `npm run build`: pass.
- `npm test`: 129/129 (127 before).
- `node scripts/e2e.mjs /tmp/sc-e2e-folders-review2`: all steps passed, 60 screenshots. The UI change in this round is the wording of one confirm dialog, which the e2e step checks.
- The reviewer's probes against the new code: after both switches the only wake is the first one (no false removals, no wake for `z.txt`, "missing" warning for the folder without `inbox`); the round with its own report gives one wake, not two; the paused employee has no `watchProblems` after the folder returns. Probe 1 as written now times out because it waits for the wake that no longer happens, so it was run with a fixed wait instead.
- After the last edit (a code comment) typecheck, build and the six engine tests about moves were run again.
