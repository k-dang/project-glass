# Outside agents and Check-ins

An app outside Glass, such as Claude Code in a terminal, signs in at the MCP address shown in Settings. Its Outside agent request waits in the Inbox, saying what the app will be able to do, until the user chooses Approve or Deny. An approved Outside agent shows in Settings with the day its connection ends and a Disconnect button, which signs it out at once. It can ask the user to read the changes in a folder: a Check-in. When the agent waits for the answer, the Check-in opens by itself over whatever the user was doing; its Inbox row opens it again. The page shows the agent's title and message, the folder, the base, who asked, and the diff, uncommitted work included. The user selects lines to leave Feedback notes, and answers with Approve or Send feedback, each with an optional message. The answer and the notes go back to the agent, and the user returns to the Inbox.

## Sub-features

- `outside-connect` approves or denies an Outside agent request.
- `check-in-feedback` reads a Check-in, leaves a Feedback note, and sends it back.
- `check-in-approve` opens a Check-in from its Inbox row and approves it.
- `outside-disconnect` signs an Outside agent out from Settings.

## How to get to it (user POV)

- Choose Inbox in the left icon rail, then the request under "Waiting on you" or "Stopped on you".
- Choose Settings in the left icon rail, then Outside agents.

## Driving it with glass-verify

Preconditions: `node $V launch --demo --run outside`, doctor, then `node $V seeded`. Run the steps in Git Bash from the repo root; the recipe plays the outside app, so it calls the MCP address itself and everything else goes through the window.

`scripts/outside-app.ts` plays the outside app, Probe. Given a token file and the MCP address it signs in; given a folder and a title too, it sends a Check-in and prints the answer. The token stays in the run's `state/`, which `stop` deletes.

Make a folder with a change to read, and note the MCP address:

```sh
S=.verify/outside/state; E=.verify/outside/evidence
app() { node .agents/skills/verify-glass/scripts/outside-app.ts $S/app-token $MCP "$@"; }
git init -q -b main $S/probe
printf 'one\ntwo\n' > $S/probe/notes.txt
git -C $S/probe add .
git -C $S/probe -c user.name=Probe -c user.email=probe@example.com commit -qm start
printf 'one\nTWO\nthree\n' > $S/probe/notes.txt
node $V click --role link --name Settings
MCP=$(node $V text | grep -o 'http://127[^ ]*/mcp'); echo $MCP
```

1. **Deny, then approve (`outside-connect`).** `app > $E/deny.log &`, `click --role link --name Inbox`, `wait --text "Probe wants to connect"`, and `js-click --selector '[role="option"]' --text "Probe wants to connect"`: the detail says "Sends the approval to 127.0.0.1:53682" and what Probe will be able to do. Screenshot. `click --role button --name Deny`: the row leaves, and `deny.log` ends `access_denied`. Run the app again into `$E/connect.log` and choose it the same way, then `click --role button --name Approve`: the log ends `Connected`, and Settings lists Probe with "Connected until" and `button "Disconnect Probe"`.
2. **Send feedback (`check-in-feedback`).** `app $S/probe "Read the notes change" > $E/feedback.log &`, then `wait --text "Select lines in the diff"`: `main "Check-in"` has opened by itself, with "probe · since main · Probe" and notes.txt at +2 −1. `click --role StaticText --name three`, `press --key ArrowDown --shift`, `wait --text "New line 1"`, `click --role button --name "Add feedback"`, `type --role textbox --name "Feedback on selected code" --text "Say why this line stays."`, `click --role button --name "Add note"`, and `wait --text "1 Feedback note goes back"`. `type --role textbox --name "Message to the agent" --text "One thing to fix."`, screenshot, and `click --role button --name "Send feedback"`: the Inbox shows again, and `feedback.log` holds `"_tag":"Feedback"` with the message and the note on `notes.txt`.
3. **Approve (`check-in-approve`).** Send another, "Read it once more", into `$E/approve.log`, and `wait --text "Select lines in the diff"`. `click --role button --name "Back to Inbox"` leaves it waiting: `js-click --selector '[role="option"]' --text "Read it once more"`, screenshot, and `click --role link --name "Read the changes"`. `click --role button --name Approve`: the row is gone and `approve.log` holds `"_tag":"Approved"`.
4. **Disconnect (`outside-disconnect`).** In Settings, `click --role button --name "Disconnect Probe"`: Probe leaves the list. Screenshot. `app $S/probe "Still there?"` prints `Refused: 401`.

## Gotchas

- The demo's own Outside agents, Claude Code and Codex, are already connected, each with a question in the Inbox; answering one is in [Inbox](./inbox.md).
- The browser page an app opens to sign in is outside Glass's window, so this recipe reads it as the app would and never shows how it looks.
- Clicking a code line only focuses the diff; `press --key ArrowDown --shift` then selects from the file's first line, whichever line you clicked.
