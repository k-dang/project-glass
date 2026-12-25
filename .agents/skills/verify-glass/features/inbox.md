# Inbox

The Inbox rail area collects everything waiting on the user, and the rail link shows how many. Its list has two sections, "Stopped on you" and "Waiting on you", each row naming where the request comes from (a Lead's Issue, a Thread with its repository and harness, the Global chat, or "Asked by <agent>" for an agent outside Glass), how long it has waited, its title, and what it asks. The detail beside the list shows the chosen request with "i / N" and Previous request and Next request. A Lead's Issue question offers its choices as buttons, if it has any, and a text box, sent with Answer; either sends the answer to the Lead as a message, and "Open <Lead> at this Issue" opens the Lead there. A Thread's Permission request or Question shows the same card as in its transcript, with "Open the Thread". An outside agent's question offers its choices and a text box, sent with Send. A Thread whose Turn failed stays until Done. A PR that is ready to merge never appears here.

## Sub-features

- `inbox-list` groups waiting requests under Stopped on you and Waiting on you, with counts in the heading and on the rail link.
- `inbox-step` moves through requests with Previous request and Next request.
- `inbox-answer` answers a Lead Issue's question by its choice buttons or in the user's own words, sending the answer to the Lead.
- `inbox-outside` answers an outside agent's question with Send.
- `inbox-done` clears a failed Thread with Done.
- `inbox-open` opens the Lead or Thread behind a request.

## How to get to it (user POV)

- Choose Inbox in the left icon rail.
- Choose a request in the list, or step with the arrows at the top right of the detail.

## Driving it with glass-verify

1. `node $V launch --demo`, doctor, then `node $V seeded`. The demo seeds Leads and Threads that wait on the user.
2. `click --role link --name Inbox`, then snapshot: `main "Inbox"` holds `heading "Inbox <n>"`, `region "Stopped on you"` and `region "Waiting on you"`, each a `listbox` of `option` rows, and an `article` whose header reads "1 / <n>" beside `button "Previous request"` and `button "Next request"`. Screenshot.
3. With "Decide where the guides live" (Docs · Issue 2) shown, `click --role button --name "docs/"`, and the row leaves the list: the demo Lead records the answer and closes the Issue. Open Threads, `click --role link --name Docs`, and `wait --text "Recorded docs/ in Notes"`: "For Issue 2, I choose docs/" sits above that reply.
4. Back in Inbox, `js-click --selector '[role="option"]' --text "Check README test coverage"`: the detail is the "The Thread asks" card with "Open the Thread" below. Screenshot. `click --role button --name "Next request"` steps to the next row.
5. `js-click` the option "Ship the retry change?", `click --role radio --name "Ship it"`, `click --role button --name Send`: the row leaves. `js-click` "Check for outdated dependencies" and `click --role button --name Done`: it leaves too.
6. `js-click` "Write down how to run the greeter locally" and `click --role button --name "Open Docs at this Issue"`: the Lead opens there.

## Gotchas

- Demo Leads keep working in the background, so a Stalled Issue can leave the list and come back, and counts move by one while you drive; assert on named rows, not on counts.
- A Thread's card here is the one its transcript shows; drive answering it from [Permission requests and Questions](./thread-requests.md).
