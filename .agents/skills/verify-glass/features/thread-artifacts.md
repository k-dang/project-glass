# Thread artifacts

An agent's files open beside its Thread. Paths the agent names in inline code or Markdown links become buttons once the Turn ends, and each opens a File pane that renders the file by type, or the Browser pane for an HTML file. In a local Thread, a video, audio, PDF or Office file opens in its default app instead. Images the agent links in Markdown show inline. Images the user attached open full size.

## Sub-features

- Browser pane: an HTML page, with Feedback notes (see [page-notes](./page-notes.md)).
- File pane: Markdown rendered, an image, code or text, "Binary file not shown", and "File too large to show". In a local Thread, `Show in folder` above the file shows it in the file manager.
- Inline image in a reply, which opens in the image viewer on click.
- A Mermaid block drawn inline in the chat.
- Attached images: a thumbnail above the user's message that opens the image viewer.
- Highlights: a pane listing what the agent pinned with a note, then the documents, pages and pictures it wrote. Closing the tab a row opened returns to the list.
- Highlight cards under the Turn that made them, up to four until `N more` shows the rest, and under a started Thread's latest Report in its Lead's chat.
- Artifact view: a card, or a Visualization's `Expand`, opens large beside the Thread's chat, with `Previous` and `Next`, a `Chat` toggle, and a message box that sends to that Thread.

## How to get to it (user POV)

In the everyday demo, the seeded pi Thread `Write up the rate limit plan` covers every sub-feature, with no prompt to type.

## Driving it with glass-verify

1. `node $V launch --demo`, doctor. Open Threads, then `click --role link --name "Write up the rate limit plan"`. `wait --text "Worked for"`, so the Turn has ended and its file paths are buttons, then `wait --text "Message box"`. Screenshot the Mermaid block and check it is drawn as a diagram: an undrawn block falls back to its source, which holds the same text.
2. Click each file button and wait for what only its pane shows, then screenshot:
   - `the plan`: `wait --text "pick an element"`.
   - `notes.md`: `wait --text "Give each Connection a token bucket."`.
   - `bucket.ts`: `wait --text "refillBucket"`.
   - `limits.bin`: `wait --text "Binary file not shown"`.
   - `poller.log`: `wait --text "File too large to show"`.
   - `chart.svg`: screenshot the chart in the File pane.
   - The inline image `Requests per minute`: screenshot the chart in the image viewer, then `press --key Escape`.
3. Click `Open attachment 1`, which scrolls it into view. Screenshot: the image viewer.
4. Click `Details`, or use the pinned details, and click `Highlights 4`. Check `Pinned` lists `The rate limit plan` above `Secondary rate limits`, and `Files it wrote` lists `chart.svg` and `notes.md` without `plan.html` or `bucket.ts`. Click `notes.md`, then `Close notes.md`: the list is back with `notes.md` focused.
5. In the list named `Highlights` under the reply, click the card `The rate limit plan`. Check the Artifact view shows the page beside the chat, reads `1 of 3`, and steps to `chart.svg` and `notes.md` with `Next`. The card `Secondary rate limits` opens in your browser instead, so it isn't one of the three.

## Gotchas

- `Show in folder`, and links that open in a default app, open real windows on the user's desktop. Check the button in a screenshot without clicking it.
- The Thread writes `poller.log` as a 10 MB file in its worktree, so its Changes show it too.
