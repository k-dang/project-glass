# Schedules

A Thread's agent or the Global chat adds a Schedule for itself when the user asks for something later or as a routine; the user has no form for one. Until it ends, it shows in the Thread's Details under Subscriptions, and in Settings' Schedules, with its note, whose it is, how it repeats, and when it is next due. When it comes due, the Thread gets an Update, "<note>: came due", which starts a Turn. A one-time Schedule then leaves both lists. End cancels one before it comes due.

## Sub-features

- `schedule-due` adds a one-time Schedule and sees it come due.
- `schedule-repeat` adds a repeating Schedule and shows its times.
- `schedule-end` cancels a Schedule from Settings.

## How to get to it (user POV)

- Ask a Thread's agent to do something later, then read the Thread's Details.
- Choose Settings in the left icon rail, then Schedules.

## Driving it with glass-verify

Preconditions: `node $V launch --demo`, doctor, then `node $V seeded`. In the demo, a message that is `call:schedule <json>` has the Thread's agent add that Schedule.

1. **Add one (`schedule-due`).** Open Threads, `click --role link --name "Look around the repository"`, `wait --text README`. `type --role textbox --name Message --text 'call:schedule {"note":"Check the README again","when":{"in":"1 minute"}}'`, `press --key Enter`, and `wait --text "The fake model saw"`. Snapshot and screenshot: `list "Subscriptions"` in Details holds the note, "Due <time>", and `button "End the Schedule Check the README again"`.
2. **In Settings.** Choose Settings: `list "Schedules"` holds the note over "Look around the repository · Due <time>". `hover --role button --name "End the Schedule Check the README again"` reaches it, then `scroll --by 200` and screenshot.
3. **Coming due (`schedule-due`).** Stay there and `wait --text "No Schedules." --timeout 90000`. Open Threads and the Thread again, and `wait --text "came due"`: the transcript's `list "Update from Glass"` reads "Check the README again: came due", its Turn has ended, and Details has no Subscriptions. Screenshot.
4. **Repeat and end (`schedule-repeat`, `schedule-end`).** Send `call:schedule {"note":"Go through the open PRs","when":{"cron":"0 9 * * 1-5"}}` and `wait --text "Cron 0 9 * * 1-5"`: Details adds the next weekday at 9:00 AM. In Settings, reach it the same way and screenshot, then `click --role button --name "End the Schedule Go through the open PRs"` and `wait --text "No Schedules."`.

## Gotchas

- Send from the named pi Thread. Choosing Threads alone opens New Thread, and a new Claude Code Thread starts in Auto, where the demo denies the call: "Auto mode is unavailable".
- A repeating Schedule can come due at most every 5 minutes, so this recipe doesn't wait for one; a one-time Schedule proves coming due.
- The demo's agent has no scripted answer to the Update, so its Turn ends without a reply.
- The demo's Global chat has no prompt that adds a Schedule, so "Global chat" as the owner in Settings isn't covered.
