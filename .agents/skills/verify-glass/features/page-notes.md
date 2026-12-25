# Feedback notes on a page

A Thread's HTML file shows in the Artifact view, and any page the user opens by address in the Browser pane, each beside the Chat. The user selects text in the page, or turns on Pick element and clicks part of it, and leaves a Feedback note in an editor over the page. Each note is pinned on the page, numbered, and attached to the next message at once. Sending the message delivers the notes with what each points at, and their pins leave the page.

## Sub-features

- Pick element: hover outlines and names the part of the page; a click opens the note editor on it instead of reaching the page, and ends picking.
- Selecting text shows Add Feedback note beside the selection.
- Saved notes show as numbered pins and in the composer's Feedback attached to this message.
- A note being written stays, with its page, while the user pages to another Artifact and back. Its page holds off reloading for an ended Turn until the note is saved or cancelled. Closing the Artifact view drops it.
- Sending delivers a `<glass_feedback>` block of page notes, and the pins leave the page.

## How to get to it (user POV)

Open a Thread whose agent named an `.html` file in inline code or a Markdown link, and click that path once the Turn ends; or click Browser in the Thread's Details and type an address. The Artifact view or the Browser pane shows the page under its address bar and the line "Select text, or pick an element, to leave a Feedback note.", with a Pick element button.

## Driving it with glass-verify

1. `node $V launch --demo`, doctor. Open Threads, then `click --role link --name "Write up the rate limit plan"`. `wait --text "Worked for"`, so the Turn has ended and its file paths are buttons.
2. `click --role button --name "the plan"`, `wait --text "pick an element"`. Screenshot.
3. Click `Pick element`, `wait --text "Click part of the page"`. `click --pane --role cell --name "5"`, then `wait --text "Add feedback"`. Snapshot: `form "Add Feedback note"` names `Table cell · Token bucket × Refill / min`.
4. `type --role textbox --name "Feedback on the selected part of the page" --text "Make this ten"`, `press --key Enter --meta`, `wait --text "attached to this message"`. Screenshot: pin 1 on the cell.
5. Pick element turned off once the cell was picked. Select the paragraph with `click --pane --role StaticText --name "Each Connection gets a burst of 20 requests and a refill of five per minute." --times 3`, then `click --pane --role button --name "Add Feedback note"`. Write and save a second note as in step 4. `wait --text "2 Feedback notes attached"`.
6. Type a message, `press --key Enter`, `wait --text "selector="`: the demo agent's reply quotes the `<glass_feedback>` block with each note's selector and text, and the sent message shows "2 Feedback notes". The pins are gone: `snapshot pins --pane` had `button "Feedback note 1"` and `button "Feedback note 2"` before sending and has neither now. Screenshot.

## Gotchas

- The note editor, Pick element and the address bar are Glass's own, not part of the page, so drive them without `--pane`.
- Pick element turns off once you pick a part, when the page changes, and when the pane closes or its Thread is hidden; it stays disabled while a note editor is open.
- The note editor saves on ⌘Enter / Ctrl+Enter; plain Enter adds a line.
