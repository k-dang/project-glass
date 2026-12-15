# Inbox

The Inbox rail area collects everything waiting on the user, and the rail link shows how many. Its list has two sections, "Stopped on you" and "Waiting on you", each row naming where the request comes from (a Lead's Issue, or a Thread with its repository and harness), how long it has waited, its title, and what it asks. The detail beside the list shows the chosen request with "i / N" and Previous request and Next request. A Lead's Issue question offers its choices as buttons; choosing one sends that answer to the Lead as a message, and "Open <Lead> at this Issue" opens the Lead there. A Thread's Permission request or Question shows the same card as in its transcript, with "Open the Thread".

## Sub-features

- `inbox-list` groups waiting requests under Stopped on you and Waiting on you, with counts in the heading and on the rail link.
- `inbox-step` moves through requests with Previous request and Next request.
- `inbox-answer` answers a Lead Issue's question by its choice buttons, sending the answer to the Lead.
- `inbox-open` opens the Lead or Thread behind a request.

## How to get to it (user POV)

- Choose Inbox in the left icon rail.
- Choose a request in the list, or step with the arrows at the top right of the detail.

## Driving it with glass-verify

1. `node $V launch --demo`, doctor, then `node $V seeded`. The demo seeds Leads and Threads that wait on the user.
2. `click --role link --name Inbox`, then snapshot: `main "Inbox"` holds `heading "Inbox <n>"`, `region "Stopped on you"` and `region "Waiting on you"`, each a `listbox` of `option` rows, and an `article` whose header reads "1 / <n>" beside `button "Previous request"` and `button "Next request"`. Screenshot.
3. With "Decide where the guides live" (Docs · Issue 2) shown, `click --role button --name "docs/"`, then `click --role button --name "Open Docs at this Issue"` and `wait --text "For Issue 2, I choose docs/"`: the Lead got the answer as a message. The demo Lead only acknowledges it, so the Issue still asks.
4. Back in Inbox, `click --role button --name "Next request"`: the detail shows the next request; for `Check README test coverage` it is the "The Thread asks" card with "Open the Thread" below. Screenshot.

## Gotchas

- Demo Leads keep working in the background, so a Stalled Issue can leave the list and come back, and counts move by one while you drive; assert on named rows, not on counts.
- A Thread's card here is the one its transcript shows; drive answering it from [Permission requests and Questions](./thread-requests.md).
