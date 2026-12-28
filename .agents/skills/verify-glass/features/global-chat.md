# Global chat

The Global chat opens over any Area from the rail or with ⌘J (Ctrl+J elsewhere), and closes back to it. Under the transcript it says what a message will carry: "Sends with" the PR or Thread in view, or "No PR or Thread in view". While it asks a Question, its rail button has a dot while the chat is closed, its composer reads "Answer the Question above first", and Start fresh is off, its tooltip saying why. Start fresh asks first, then empties the chat for a new Session; the old one moves to Earlier Sessions, listed by when it started and ended, to read but not continue. It works only when the user writes: a Thread it starts shows in Threads, and nothing about it arrives in the chat.

## Sub-features

- `global-open` opens and closes the chat over an Area.
- `global-question` answers its Question.
- `global-send` sends a message, with the PR in view when there is one.
- `global-fresh` starts a new Session.
- `global-earlier` reads an ended Session.
- `global-start-thread` has it start a Thread, and hears nothing when that ends.
- `global-change-setting` has it change a setting, which an open Settings page shows.

## How to get to it (user POV)

- Choose Global chat at the bottom of the left icon rail, or press ⌘J (Ctrl+J elsewhere).

## Driving it with glass-verify

Preconditions: `node $V launch --demo`, doctor, then `node $V seeded`, which leaves the Global chat with a Question waiting.

1. **Open (`global-open`).** Snapshot: `button "Global chat"` holds "Waiting on you". `click --role button --name "Global chat"`, `wait --text "Which files should I look at?"`, snapshot: `dialog "Global chat"` holds the Question. `hover --role button --name "Start fresh"` and `wait --text "Answer its Question, then start fresh."`; screenshot.
2. **Answer (`global-question`).** `click --role radio --name "Only the README"`, `click --role button --name Answer`, then `wait --text "Answered: Only the README"` and `wait --text "The fake model saw: Only the README"`.
3. **Send (`global-send`).** `type --role textbox --name Message --text "What should I read first?"`, `press --key Enter`, `wait --text "Fake reply to: What should I read first?"`. Screenshot.
4. **Start fresh (`global-fresh`).** `click --role button --name "Start fresh"`: `alertdialog "Start fresh?"` says this Session moves to Earlier Sessions. Screenshot, then `click --role button --name "Start fresh"` again, now the dialog's. Snapshot: the transcript is empty.
5. **Earlier Sessions (`global-earlier`).** `click --role button --name "Earlier Sessions"`, then `js-click --selector '[role="dialog"] li button' --text "–"`, the one Session there, and `wait --text "Fake reply to: What should I read first?"`. Screenshot: the old transcript, with no Message box. `click --role button --name Back` twice returns to the new Session.
6. **With a PR in view (`global-send`).** `click --role button --name "Close the Global chat"`. Open `https://github.com/octo-org/hello-world/pull/1` in Reviews and `wait --text "PR overview"`. `press --key j --meta`, then `wait --text "Sends with octo-org/hello-world#1"`. Send "Is this PR ready?" and `wait --text 'The fake model saw: {"revision"'`: it read the PR, and "From octo-org/hello-world#1" sits above the message. Screenshot.
7. **Start a Thread (`global-start-thread`).** Send "Start a Thread in octo-org/hello-world from main: Write a note" and `wait --text 'The fake model saw: {"thread"'`. Close the chat and open Threads: the new Thread is listed. Once it finishes, open the chat again: it holds no `list "Update from Glass"`. Screenshot.
8. **Change a setting (`global-change-setting`).** Choose Settings, then Agent reviews, open the chat over it, and send `Call change_setting with {"change":{"_tag":"ReviewPrompt","prompt":"Look only at naming."}}`. `wait --text 'The fake model saw: {"tours"'`, close the chat and snapshot: the Review prompt field holds the new text. Screenshot.

## Gotchas

- The demo's Global chat answers by its prompt: one that starts with "Ask me" brings a Question, "this PR" reads the PR in view, the "Start a Thread in …" line starts one, "Call <tool> with <JSON>" calls that Glass tool, and anything else gets "Fake reply to: …".
