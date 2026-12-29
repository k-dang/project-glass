# Thread composer

A Thread's composer keeps working while its Turn runs. Sending then Queues the message in a list above the composer headed "Queued · Starts when the agent finishes"; Queued messages start in order as Turns end. ⌘Enter (Ctrl+Enter too) Steers the running Turn instead: the message shows at once in a dashed bubble under "Waiting for the agent", then in the Turn under "Steered" where the agent took it in. Queued messages are dashed bubbles too. While the Turn runs each offers Steer, which moves it into the running Turn, and Cancel; one with Feedback notes offers only Cancel, as does any while the agent waits on an answer. In an empty composer ⌘Enter Steers the first Queued message that can be, whose button shows the shortcut. Stop (the square button) ends the Turn "Stopped after …" and leaves the Queued messages under "Queued · Waiting until you send", each with Send now and Cancel; Steers the agent hadn't taken in come back first. A sent message shows in the chat, or the Queue while a Turn runs, before the backend has it, and the composer stays focused. "Waiting for connection" shows above the composer while the backend is unreachable, and "Sending…" once a send takes over a second. Images can be pasted or dropped into a message, ↑ in an empty composer recalls the last message, and unsent text survives switching Threads.

## Sub-features

- `composer-queue` Queues messages sent while a Turn runs and starts them in order as Turns end.
- `composer-steer` puts a ⌘Enter message into the running Turn, shown as a Steer.
- `composer-stop` ends the Turn stopped, keeps the Queued messages waiting, and puts back an unsent Steer.
- `composer-background` keeps a Thread in the Working section while a background task runs between Turns.
- `composer-send-now` and `composer-cancel` start or drop a waiting Queued message.
- `composer-stash` sets the message aside with ⌘S (Ctrl+S too) and restores it in any Thread.
- `composer-ask-in-side-chat` opens a side chat with text selected in an agent's reply as a quote in its unsent message.
- `composer-cite` puts text selected in an agent's reply into the message as a quote chip, with an optional comment. A click on the chip edits the comment; once sent, the quote is a card with the text around it and the comment below, and a click shows where it came from.

## How to get to it (user POV)

- Choose Threads in the left icon rail, then a Thread under Local.
- Type in the Message box and press Enter to send or Queue, or ⌘Enter to Steer.
- Under a Queued message, click Steer (Send now once no Turn runs) or Cancel (✕), or press ⌘Enter in an empty composer to Steer or send the next one.

## Driving it with glass-verify

Preconditions:

- `node $V launch --demo`: `pnpm dev:fake`'s backend, which seeds its Threads on its own fake GitHub and model provider. `node $V doctor` passes. Run `node $V seeded` before opening `Inspect the repository layout`, whose Turn starts during seeding.

- **A running Turn.** `click --role link --name "Threads"`, open the folded Working section with `js-click --selector 'section[aria-label="Working"] button' --text Working`, then `click --role link --name "Inspect the repository layout"`, and `wait --text "Keep working until I stop you."`: its Turn is already running and keeps going until stopped, so Queue, Stop, Send now, and Cancel need no race. For a Turn that ends by itself, open `Look around the repository`, `wait --text "README"`, run `fake-model hold`, then send "Write the greeting, slowly": the Turn waits until `fake-model release`, then streams for about 3 seconds. Without the hold it ends too soon to act on.
- **Queue (`composer-queue`).** While a Turn runs, `type` and `press --key Enter`, `wait --text "Queued · Starts when the agent finishes"`, and capture `queued`: `region "Queued messages"` lists `button "Steer: <message>"` and `button "Cancel: <message>"`. On `Look around the repository`'s held Turn, `fake-model release` once captured; each Queued message starts as its own Turn once it ends, answered "Got it: …".
- **Steer (`composer-steer`).** In a held Turn on `Look around the repository`, `type` a message and `press --key Enter --meta`, `fake-model release`, then `wait --text "Steered" --timeout 40000` (the held reply finishes first) and capture `steered`: "Steered" sits over the message inside the Turn. `wait --text "Got it: “<message>”"` for its answer. Once the Turn ends, its work, the Steer included, folds behind `button "Worked for <n>s"`.
- **Stop (`composer-stop`).** On `Inspect the repository layout`, Queue one message, Steer another, `click --role button --name "Stop"`, `wait --text "Queued · Waiting until you send"`, and capture `stopped`: the Turn reads "Stopped after …" and the Steer is the first Queued message.
- **Send now and Cancel.** `click --role button --name "Send now: <message>"` (only after Stop) or `"Cancel: <message>"`; Send now starts a Turn with that message, which ends with `button "Worked for <n>s"` above its reply.
- **Background work (`composer-background`).** With the Working section open, open `Check for outdated dependencies`, a Claude Code Thread, send "Run `sleep 20` in the background", then open `Look around the repository`. The first Thread stays in `region "Working"`, marked Working, after its Turn ends. About 20 seconds later the command ends and starts a Turn; once that Turn ends, the Thread is back in `region "Local"`, marked Finished.
- **Cite (`composer-cite`).** On `Look around the repository`, `click --role StaticText --name "It ran " --times 3` selects that paragraph and shows `button "Cite"` beside it. Click it, `type --role textbox --name "Comment on the quote"` or leave it empty, and `press --key Enter`: the Message box holds `button "Quote: <the quote's start>"`, with `, comment: <comment>` after it if there is one. Click it to edit the comment. Then `press --key Enter`: the reply repeats the message as the agent got it, with `[quote 1]` in place and a `<glass_quotes>` block after it. Click the link in the sent message: the transcript scrolls to the passage and highlights it for about 2.5 seconds. Selecting a user message, tool output, thinking, or text across two replies shows no Cite.
- **Ask in side chat (`composer-ask-in-side-chat`).** Select text as for Cite, then `click --role button --name "Ask in side chat"`: a Side chat tab opens under `Context from <Thread>`, and `textbox "Message the side chat"` has focus and holds the quote's chip after anything already typed there. Nothing is sent. Send it, then click the quote in the sent message: the Thread beside it highlights the passage and the side chat stays open. Text selected in the side chat offers only Cite. To check a running Turn, hold the fake model (`fake-model hold`), send the Thread a message, then ask in a side chat: the reply repeats a `<glass_running_turn>` block.
- **Stash (`composer-stash`).** `type` a message, `press --key s --meta`, then `wait --role button --name "Stashed messages: 1"`. Stash a second one and press it again in the empty composer: `menu "Stashed messages"` opens in the tab's place with the newest highlighted. Enter restores it after anything already written, and Delete removes it. With only one stashed, the shortcut restores it without the menu. The Agent review's `textbox "Follow up"` takes no images, so its tab leaves out messages that have them. `relaunch` empties the Stash.
- **Proof.** A snapshot and screenshot of each state; `region "Queued messages"` in the snapshot lists the Send now and Cancel buttons.

## Gotchas

- Besides the seeded `Inspect the repository layout` and `Locate the greeting tests`, only a message containing "slowly", sent to a pi or Codex Thread, keeps a demo Turn running, and only for about 3 seconds; other demo replies end within seconds, so Queue, Steer, and Stop have nothing to act on. `fake-model hold` before sending keeps any Turn running until `fake-model release`.
- `type` replaces the box's text without a key press, so send with `press --key Enter`.
- `--demo` brings its own fake GitHub, so it doesn't combine with `--github fake`.
- A message that is `call:<glass tool> <json input>`, such as `call:list_thread_places {}`, has a Thread's agent, pi, Claude Code or Codex, call that Glass tool, so `create_thread` and `send_thread_message` start and message other Threads and the parent gets "Update from Glass" when they end. It works on this device and in a Sandbox (Codex on this device only), but a Thread in a Sandbox can only create and message Threads in a Sandbox.
