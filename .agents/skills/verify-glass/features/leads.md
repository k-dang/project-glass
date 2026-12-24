# Leads

A Lead is a Thread the user keeps for one area of work. It files an Issue for each piece, starts Threads to do them, and asks for the user only when something needs them. Threads lists Leads first, each with its mark, a line such as "3 waiting on you · 1 working" or "All quiet", and the Threads it started folded under it. A Lead's chat folds routine updates it has nothing to say about, such as "1 background update · #2 merged". Above its message box, the "Needs you" card steps through what waits on the user: a Thread's Question or Permission request, or an Issue's question, answered with one of its choices or in the card's own text box. The card joins the message box and minimises to its header. A PR that is ready to merge isn't in it: the Lead says so in its reply, and its Issue stays under In progress. The Lead pane beside the chat opens on Home, which shows only live work: Needs you, where choosing a request brings it up in the card, and Working. More, whose heading is left out when neither shows, leads to four pages, each with a way back: Issues, grouped under Needs you, In progress and Done, where an Issue opens to its text, PRs and Threads; Pull requests; Threads; and Notes, which holds the Mandate, the Rules, and the notes its agents wrote. Retire, at the foot of Home, removes the Lead once confirmed. An eye button, Preview, at the top right of an open Note or Issue's text renders both as Markdown.

## Sub-features

- `lead-list` shows each Lead's standing and its Threads in the Threads list.
- `lead-needs-you` answers requests from the card above the message box.
- `lead-home` shows the Lead's live work, and `lead-issues` every Issue by where it stands.
- `lead-notes` reads Notes, previews them as Markdown, edits their text, and adds the suggested rule to the Rules.
- `lead-wake` wakes a Lead whose Turn was cut off with its agent host.
- `lead-new` starts a Lead, in a repository or in none, which introduces itself and waits for the first message.

## How to get to it (user POV)

- Choose Threads in the left icon rail, then a Lead under Leads.
- Choose the + beside Leads (`button "New Lead"`) to start one.

## Driving it with glass-verify

Preconditions: `node $V launch --demo`, `node $V doctor`, then `node $V seeded`. The demo seeds two Leads, `Docs` and `Greeter`.

1. **Needs you (`lead-list`, `lead-needs-you`).** Open Threads, `click --role link --name Greeter`, `wait --text "Needs you"`, snapshot and screenshot. `region "Lead requests"` holds the count `1/<n>`, `button "Previous request"`, `button "Next request"`, and the request's own card. Step through it with `Next request`. `click --role button --name "Needs you"` minimises it to its header, joined to the message box; the Lead remembers that across a relaunch, and the same button opens it on the request you left. Open Lead `Docs`: the card on "Decide where the guides live" has `button "docs/"`, `button "guides/"`, and `textbox "Or answer in your own words"` with `button "Answer"`; an Issue without choices has `textbox "Your answer"`. Type an answer and `press --key Enter`: the card reads "Sent … to Docs", and the chat shows the message "For Issue 2: …". Answering a Thread's card is in [Permission requests and Questions](./thread-requests.md).
2. **Home (`lead-home`).** `tabpanel "Lead"` opens on Home: `region "Needs you"`, `region "Working"`, and `region "More"`, whose buttons read like `Issues 3 open`. `js-click --selector 'section[aria-label="Needs you"] button' --text "Check how the tests start"`: `region "Lead requests"` turns to that Permission request. Screenshot.
3. **Issues (`lead-issues`).** `js-click --selector 'section[aria-label="More"] button' --text Issues`, then `js-click --selector 'section[aria-label="Done"] button' --text "Map the greeter"`: the Issue opens to its text and `list "Threads of Issue 4"`. `button "Back to Issues"`, then `button "Back to Home"`, return. "Fix the typo in the README", whose PR #2 is ready, is under In progress, and opening it lists the PR. Open `link "#3"` and choose Merge: the Lead gets an Update ending in `#3 merged` and moves Issue 5 to Done. Merging #2 tells it nothing, since that PR has another author. Screenshot.
4. **Notes (`lead-notes`).** `js-click --selector 'section[aria-label="More"] button' --text Notes`: the Mandate shows first. `click --role button --name Edit`, `type --role textbox --name "Text of Mandate" --text "The greeter repository and its docs."`, `click --role button --name Save`, and `wait` for the new text. Open Rules with `js-click --selector 'ul[aria-label="Notes"] button' --text Rules`, then `js-click --selector 'section[aria-label="Rules"] button' --text "Fresh check before PRs"`: the editor opens with the suggested rule after the existing text. Save, and the suggestion is gone while the rule is in the Rules. `click --role button --name Preview` renders the open Note as Markdown, and Issue text too.
5. **New Lead (`lead-new`).** `click --role button --name "New Lead"`: `dialog "New Lead"` asks for a name, where it works, and its agent. `type --role textbox --name "Lead name" --text "Probe"`, `click --role button --name "Start Lead"`, `wait --text "I'm your Lead for one area"`. Screenshot: the Lead introduces itself with "No repository" and things it can pick up, and its panes offer no Changes. Choosing a repository in the dialog shows its base branch, and the Lead then names that repository instead.
6. **Wake after a cut-off Turn (`lead-wake`).** `fake-model hold`, send the Lead a message, and `wait` for "Holding a model response" in `services.log`. End the run's own agent host: its process id is the one `node $V ps` shows running `agentHost.mjs` from this run's `state/`, never one outside it. `fake-model release`, then `wait --text "A Turn was cut off, so Glass woke the Lead"`. Screenshot: the lost Turn reads "Cut off", and one Automatic turn follows it.

## Gotchas

- Demo Leads keep working in the background, so counts move while you drive; assert on named Issues and Threads.
