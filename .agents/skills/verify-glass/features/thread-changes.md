# Thread changes

A local Thread's Changes view shows its worktree diff. The view keeps its Revision until Show latest, even when another Turn changes files. The user can leave Feedback notes on lines of it, kept beside their code across restarts. Each saved note goes straight onto the Thread's message, listed there collapsed under a count, which sends the notes with their code as one message, or queues it while a Turn runs. After Show latest, earlier notes leave the Changes pane and stay on the message with their code. Canceling queued feedback returns its notes to the message.

## Sub-features

- Read a Thread's changes in a pane beside its Chat, widen the pane over the Chat with its Full width toggle and back with Escape, and explicitly move to its latest changes.
- Select lines by keyboard, add a Feedback note, edit it in place, find it under its line after a relaunch, see it leave the pane after Show latest while the message keeps it with its code, and remove it.
- Send a saved note to the idle Thread, and queue more while a Turn runs.
- Cancel queued feedback, find its note back in Changes, edit it, and send it again.

## How to get to it (user POV)

Open a Thread and press Ctrl+D (⌘D on macOS), then D, to open Changes in a tab of the side panel. Ctrl+D again hides the panel with its tabs, and `Close Changes` closes the tab. Changes is also in the Thread's Details: on a window at least 1200px wide they float as a card under the Details button at the Chat's top right while the side panel is hidden; otherwise that button opens them. The side panel's button is to the right of the Details button, and at the right end of the tab row while the panel is open.

## Driving it with glass-verify

1. `node $V launch --demo`, doctor, and snapshot. Choose the Threads rail link, then `Look around the repository`. `wait --text README`.
2. Snapshot and screenshot `chat-before`. `type --role textbox --name Message --text "Write a note"`, `press --key Enter`, then `wait --text "Done."`, its whole reply: the Turn has ended, and its bash call is folded behind `button "Worked for <n>s"`. This exact demo message makes the real pi CLI write notes.txt, scripted by the demo model.
3. In the floating Details, click Changes: its name includes the line counts, so `click --role button --name "Changes 1 line added"` (copy it from the snapshot). Snapshot and screenshot `thread-changes`: `tabpanel "Changes"` sits beside the Chat with notes.txt collapsed, since it has no note yet; `click --role button --name "Show notes.txt"` and `wait --text "hello from the agent"`. `click --role button --name "Full width"` widens the pane over the Chat; `press --key Escape` returns it.
4. Send `Write another` in Message, beside the pane.
5. `wait --text "changed files since you opened these changes"`. Snapshot and screenshot `held-changes`: more.txt is absent. `click --role button --name "Show latest"`: both files appear, collapsed unless they hold a note. `click --role button --name "Show more.txt"`, `wait --text "a second note"`, then snapshot and screenshot `latest-changes`. Stop.

Feedback notes, from step 3's Changes:

1. `click --role StaticText --name "hello from the agent"`, `press --key ArrowDown --shift`, `wait --text "New line 1"`. Click `Add feedback`, `type --role textbox --name "Feedback on selected code" --text ...`, click `Add note`, and `wait` for the text. Snapshot: `article "Feedback on notes.txt New line 1"` under the line, and `region "Feedback attached to this message"` above Message, collapsed to `1 Feedback note attached to this message`. The pane has no file list or Feedback tab: files without notes start collapsed and notes sit under their lines.
2. Click `Edit`, type new text, click `Save changes`, `wait` for it.
3. Run `kill-backend` four times, each once `doctor` shows Backend health OK again, then `wait --text "keeps stopping"` and click `Relaunch Glass`. Reopen the Thread's Changes: notes.txt starts expanded because it has a note, and the edited note is under its line, without an Older version label.
4. Run step 4 above, then `Show latest`. The note leaves the Changes pane; clicking `DisclosureTriangle "1 Feedback note attached to this message"` above Message shows it with `hello from the agent` as its code. Click its `Remove`; the attachment disappears.

Sending feedback, from a note added in Changes:

1. `wait --text "attached to this message"`. Type an instruction in Message, screenshot, and click `Send`. `wait --text "glass_feedback"`: the demo Thread's reply quotes the `<glass_feedback>` block it received, with the note's code, and the note is gone from Changes and from the message.
2. Send `Please work slowly` (about 17s of reply), then at once add another note in Changes and click `Send`. `wait --text "Queued · Starts when the agent finishes"` and screenshot the Queued message. `wait --text "All done"`, then the queued feedback starts its own Turn.
3. To cancel it in time, queue it behind two slow messages: send `Please work slowly`, then `Please work slowly again`, then add a note and click `Send`. Type something in Message and click `Cancel: Feedback notes without a message`: the typed text stays. The note is back on the message and under its line in Changes; `Edit` it and click `Send`. The reply quotes the edited note.

## Gotchas

- The demo backend writes files only for messages containing a key of `unscriptedReply` (`apps/server/test/demoThread.ts`), and in its scripted Threads (`apps/server/test/demoLongThread.ts`, `apps/server/test/demoReports.ts`, `apps/server/test/demoArtifacts.ts`). Other demo messages do not write files.
- These steps need a window at least 1200px wide (`launch` opens one at 1280px), so Details float over the Chat in `complementary "Details"`. They fall back to the `Details` button while the side panel is open; `Hide details` at the Chat's top right hides them.
- The Changes pane is deliberately pinned while its tab stays open, even behind another tab; closing the tab or hiding the side panel, then reopening it, reads the latest changes.
- Line numbers aren't buttons in the accessibility tree, so click a code line to focus the pane, then select with `press --shift`. The selection starts in the file at the top of the pane, whichever file you clicked: with several files open, collapse or scroll past the ones above, and check the `article` names the file you meant.
- Any change to the Thread's files makes every earlier note older, even on a file that didn't change, so Show latest takes them all off the pane.
