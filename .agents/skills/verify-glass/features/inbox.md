# Inbox

The Inbox rail area collects what agents outside Glass ask of the user, and the rail link shows how many wait. Its list has one row for each: an Outside agent request, a Check-in, or a question, approval, review or action an Outside agent requested, with who asked, how long it has waited, its title, and a preview. Those an agent has stopped for come first, then the oldest. The detail beside the list shows the chosen one with "i / N" and Previous request and Next request, and how to answer it: choices and a text box with Send for a question, approval, review or action, "Read the changes" for a Check-in, and Approve or Deny for a connection. Glass's own work never appears here: a Thread's Permission request, what a Lead asks about its Threads and the Global chat's Question are answered where they live, and the rail dots Threads and the Global chat while one waits.

## Sub-features

- `inbox-list` lists the waiting requests, with the count in the heading and on the rail link.
- `inbox-step` moves through requests with Previous request and Next request.
- `inbox-answer` answers an outside agent's question with Send.
- `inbox-empty` says "No outside agent is waiting on you."

## How to get to it (user POV)

- Choose Inbox in the left icon rail.
- Choose a request in the list, or step with the arrows at the top right of the detail.

## Driving it with glass-verify

1. `node $V launch --demo`, doctor, then `node $V seeded`. The demo seeds one question each from Claude Code and Codex.
2. **List (`inbox-list`).** `click --role link --name Inbox`, then snapshot: `main "Inbox"` holds `heading "Inbox 2"`, `listbox "Requests"` with an `option` "Asked by Claude Code" and one "Asked by Codex", and an `article` whose header reads "1 / 2". No row names a Lead or a Thread, though the rail's Threads link reads "Needs you" and Global chat "Waiting on you". Screenshot.
3. **Step (`inbox-step`).** `click --role button --name "Next request"`: the detail is "Which branch should the gateway timeout fix go to?".
4. **Answer (`inbox-answer`).** `js-click --selector '[role="option"]' --text "Ship the retry change?"`, `click --role radio --name "Ship it"`, `click --role button --name Send`: the row leaves and the count reads 1.
5. **Empty (`inbox-empty`).** Answer the other one too, and `wait --text "No outside agent is waiting on you."`. With `launch --demo --scenario permission`, choose Inbox: nothing waits there, while the rail dots Threads.

## Gotchas

- Approving an Outside agent and reading a Check-in are in [Outside agents and Check-ins](./outside-agents.md).
- What Glass's own work asks is in [Leads](./leads.md), [Permission requests and Questions](./thread-requests.md) and [Global chat](./global-chat.md).
