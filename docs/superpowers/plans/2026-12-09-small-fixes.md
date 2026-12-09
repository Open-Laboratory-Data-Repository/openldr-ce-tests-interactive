# Small fixes after stage 4

Seventeen small problems put off in stages 1 to 4. Each is fixed test first, in its own commit, and
Codex reviews each one before the next. Nothing here changes how a run is scored.

Proposed fix for each, in the order I would do them.

## The Start screen and removal (stage 4)

1. **A checklist with broken settings disappears.** The Start screen lists it greyed out, with the
   reason, and it cannot be started.
2. **Remove is offered when something else will still block the start.** For example, another program
   on a lock port. The page offers Remove only when removing the list clears every reason the start is
   refused. Otherwise it shows the reasons and no Remove button.
3. **A refusal from the started `ti run` answers 500.** It answers 409, with the same text, as the
   server's own refusals do.
4. **The 20 s start limit includes the checkout clone.** The limit counts from the end of the clone,
   so a slow clone no longer kills a start and leaves a run folder in "starting".
5. **The removal record.** Each removal writes one line to the server log, and `removals.jsonl` also
   records what was still in the way afterwards.
6. **Root-owned files can stop a folder removal halfway.** The preview checks the folder first. A file
   it cannot delete is a blocker that names the file and says it needs `sudo`, so nothing is removed.
7. **Gaps in the check for processes using a folder.** Paths are compared after following symlinks, and
   the scan no longer holds up the server. Processes of other users still cannot be seen; the README
   says so.
8. **A `ti run --reuse` from a terminal can race a page removal.** The command takes its locks before
   it checks the install, as a page start does.

## The runner (stage 2)

9. **A stop waits the full grace time** even when the agent's processes are already gone. It returns
   as soon as they are gone.
10. **Names written to the event log are not passed through the secret filter.** They are.

## The page (stages 1 and 3)

11. **The count line leaves out GIVEN.** Now that partial runs write GIVEN, the line counts it, so it
    adds up.
12. **A link, or a half-written evidence file, is listed and then answers "no longer there".** Links
    are not listed, and a file still being written is listed only once it is complete.
13. **Feed events in the same second can swap places.** They keep the order they were written in.
14. **A MagicDNS name gets a bare 403.** The page says to open it with the Tailscale IP address.
15. **A verdict is offered on a run that has no operator folder.** The verdict controls are hidden
    there, with one line saying why.
16. **A picture's type is checked only after its whole upload is read.** The type is checked first,
    and a wrong type is refused before the upload is read.
17. **A stale code comment** in `web/view.mjs` is removed.

## How it ends

The whole suite and the browser check pass after each fix. Screenshots for each change you can see.
One review of the whole branch at the end, then I ask you how to merge.
