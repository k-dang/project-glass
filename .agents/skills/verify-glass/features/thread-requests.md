# Permission requests and Questions

A local Thread has a Permission mode (Default, Accept edits, Auto, Bypass; pi has no Auto), chosen in New Thread and changeable from the composer. When the agent wants to run something its mode doesn't allow, an "Allow <tool>?" card shows the tool and its input, to Allow, or Deny with an optional reason. A Question is docked on the message box with its options and a field for an answer in the user's own words; the chat keeps a card with the question and its answer. An async Question, which only Codex asks, doesn't hold the agent: it stays open after the Turn, takes messages meanwhile, and has an × that dismisses it. While a request waits, the Threads list marks the Thread "Waiting on you" and for a Permission request the composer reads "Answer the Permission request above first". Stop ends the Turn "Stopped after …" and the card reads "No longer answerable: its Turn ended."

## Sub-features

- `request-allow` and `request-deny` answer a Permission request, and the Turn goes on.
- `question-answer` answers a Question with an option or the user's own words.
- `question-async` answers a Codex async Question during its Turn or after it, or dismisses it.
- `request-waiting` marks the Thread in the Threads list and blocks the composer while a card waits.
- `request-stop` stops the Turn while a card waits, leaving the card no longer answerable.
- `permission-mode` picks the mode in New Thread and changes it from the composer.

## How to get to it (user POV)

- Choose Threads in the left icon rail; New Thread opens with the composer.
- New Thread starts on the harness of the newest Thread, which varies in the demo, with Permission mode Auto, or Bypass for pi; change either from its chip.
- Send a message asking for a command in backticks, such as ``Please run `touch notes.txt` ``, or one that starts with "Ask me" for a Question.

## Driving it with glass-verify

Preconditions:

- For a single waiting request, use `node $V launch --demo --scenario permission` and `node $V seeded`, then `click --role link --name Threads`, `js-click --selector a --text "Please run"`, and `wait --text "Allow Bash?"`. Allow or deny there; the dot on Threads clears. `relaunch` keeps a pending request or the completed decision. Stop and launch again for a fresh request. The local provider logs to `evidence/services.log`.

- `node $V launch --demo`. `pnpm dev:fake`'s backend runs Claude Code Threads on the real `claude` the pinned SDK ships, against its own fake Anthropic API and Claude config, so no model is called and nothing is charged.

- **Start a Claude Code Thread.** `click --role link --name "Threads"`, `wait --text "Local"`; if the harness chip reads `button "pi: gpt-test"`, click it, then `click --role button --name "Claude Code"` and `press --key Escape`. Its Permission mode starts at Auto, which runs commands without asking: `click --role combobox --name "Permission mode"`, then `click --role option --name Default`.
- **A waiting Permission request (`request-waiting`).** `type --role textbox --name "Message" --text 'Please run `touch notes.txt`'`, `press --key Enter`, `wait --text "Allow Bash?"`, `wait --text "Waiting on you"`, and capture `card-waiting`.
- **Allow or Deny (`request-allow`, `request-deny`).** `click --role button --name "Allow"`, then `wait --text "The fake model saw"`; or type a reason into `textbox "Why not? (optional)"` and `click --role button --name "Deny"`.
- **A Question (`question-answer`).** Send `Please ask me which files to read`, `wait --text "Which files should I look at?"`, click an option, such as `click --role radio --name "Only the README The quickest overview"` (each radio's name includes its description), or type into `textbox "Or answer in your own words"`, then `click --role button --name "Answer"` and `wait --text "Answered: Only the README"`.
- **A Question from pi (`question-answer`).** In a pi Thread, such as `Look around the repository`, send `call:glass_ask_user {"question":"Which files should I look at?","options":["Only the README","Everything"]}`, or leave out `options` for a box to type in. It asks in any Permission mode, without a Permission request first. Answer it, and `wait --text "The fake model saw: Only the README"`: pi carried on in the same Turn.
- **A Question from Codex (`question-answer`).** In a Codex Thread, send `call:request_user_input {"questions":[{"id":"scope","header":"Scope","question":"Which files should I look at?","options":[{"label":"Only the README","description":"The quickest overview"}]}]}`. Codex refuses a question without options, and always adds a box for the user's own words. Answer it, and `wait --text "The fake model saw"`; `Answered: Only the README` stays on the card.
- **An async Question from Codex (`question-async`).** In a new Codex Thread on GPT-6.3-Astra (Codex gives GPT-6-Luna no such tool), send `call:request_user_input_async {"questions":[{"title":"Which files should I look at?","options":["Only the README","Everything"]}]}`. The fake model works on for about ten seconds after it asks. Answer while it does, or after `wait --text "All done."`, and the answer shows as a message labelled Answer. `click --role button --name "Dismiss the question"` leaves the card reading "Dismissed without telling the agent."
- **Stop while a card waits (`request-stop`).** With a card waiting, `click --role button --name "Stop"`, `wait --text "Stopped after"`, `wait --text "No longer answerable"`, and capture `stopped`; the Thread's own row in the Threads list no longer reads "Waiting on you" (some seeded Threads always do). A next message then runs and ends "Done in …".
- **Proof.** A snapshot and screenshot of each state, and `services.log` in the evidence: one `messages` line per model call, naming the tool the fake asked for, shows the real CLI reached the fake.

## Gotchas

- The real CLI approves read-only commands such as `ls` itself, even in Default; ask for a command that changes something, such as `touch`, to get a card.
- The fake model only calls a tool for a command in backticks, a message that starts with "Ask me", or a message that is `call:<glass tool> <json input>`, such as `call:list_thread_places {}`, which calls that Glass tool; anything else gets "Fake reply to: …" and the Turn ends at once.
- The demo runs the `codex` on your PATH; without one, Settings says "Codex isn't installed" and Codex Threads can't start. A Codex Thread takes the same prompts, except "Ask me": see its Question above. A command's card reads "Allow shell?", and on Windows the command runs in PowerShell. In Auto the fake model approves the command itself, so choose Default for a card. Every model but GPT-5.5 can run a command, since GPT-5.5 lacks the tool the fake calls.
- Some of the Lead Greeter's Threads already wait on you; start a new Claude Code Thread so the cards you drive are your own.
