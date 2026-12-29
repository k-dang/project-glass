# Thread artifacts

Paths the agent names in inline code or Markdown links become buttons once the Turn ends. An HTML file, an image, a video or a `localhost` page opens in the Artifact view, a large dialog with the Thread's chat beside it; Markdown, code and other text opens in a File pane beside the Thread. A link, a Highlight's card and a row of the Highlights pane all follow that rule. In a local Thread, an audio, PDF or Office file, or a video Glass can't play such as `.mkv`, opens in its default app instead. Images and videos the agent embeds in Markdown show inline. Images the user attached open full size.

## Sub-features

- Artifact view: an HTML file or `localhost` page with Feedback notes (see [page-notes](./page-notes.md)), an image, or a Visualization from its `Expand`, beside the Thread's chat, with `Previous` and `Next`, a `Chat` toggle, and a message box that sends to that Thread.
- Video: an MP4, M4V, MOV or WebM file plays in the Artifact view, on this device or in a Sandbox, at any size. It pauses while another Artifact shows. When a Turn ends it loads the file again at the same moment, once it isn't playing. One it can't play says so, and in a local Thread offers `Open in its default app`.
- File pane: Markdown rendered, code or text, "Binary file not shown", and "File too large to show". In a local Thread, `Show in folder` above the file shows it in the file manager.
- Inline image in a reply, which opens in the image viewer on click.
- Inline video in a reply, which plays there. `Expand` pauses it and opens it in the Artifact view, and starting any video pauses the others.
- A Mermaid block drawn inline in the chat.
- Attached images: a thumbnail above the user's message that opens the image viewer.
- Highlights: a pane listing what the agent pinned with a note, then the documents, pages and pictures it wrote. Closing the tab a row opened returns to the list.
- Highlight cards under the Turn that made them, up to four until `N more` shows the rest, and under a started Thread's latest Report in its Lead's chat.
- A started Thread's card in its Lead's chat, and any link or card inside the Artifact view, open text files in the Artifact view too, since that Thread has no side panel there.

## How to get to it (user POV)

In the everyday demo, the seeded pi Thread `Write up the rate limit plan` covers every sub-feature, with no prompt to type.

## Driving it with glass-verify

1. `node $V launch --demo`, doctor. Open Threads, then `click --role link --name "Write up the rate limit plan"`. `wait --text "Worked for"`, so the Turn has ended and its file paths are buttons, then `wait --text "Message box"`. Screenshot the Mermaid block and check it is drawn as a diagram: an undrawn block falls back to its source, which holds the same text.
2. Click each file button and wait for what only it shows, then screenshot. The first three open the Artifact view, which `press --key Escape` closes; the rest open a File pane:
   - `the plan`: `wait --pane --text "Rate-limit the poller"`.
   - `chart.svg`: the chart, large.
   - `recording.webm`: a number counting down in a player reading `0:00 / 0:08`.
   - `notes.md`: `wait --text "Give each Connection a token bucket."`.
   - `bucket.ts`: `wait --text "refillBucket"`.
   - `limits.bin`: `wait --text "Binary file not shown"`.
   - `poller.log`: `wait --text "File too large to show"`.
   - The inline image `Requests per minute`: screenshot the chart in the image viewer, then `press --key Escape`.
   - The inline video `The bucket emptying and refilling`: screenshot its first frame, then click `Expand The bucket emptying and refilling` and check the Artifact view shows the recording.
3. Click `Open attachment 1`, which scrolls it into view. Screenshot: the image viewer.
4. Click `Details`, unless its card already shows, and click `Highlights 5`. Check `Pinned` lists `The rate limit plan`, `The poller, limited` and `Secondary rate limits`, and `Files it wrote` lists `chart.svg` and `notes.md` without `plan.html` or `bucket.ts`. Click `notes.md`, then `Close notes.md`: the list is back with `notes.md` focused.
5. In the list named `Highlights` under the reply, click the card `The rate limit plan`. Check the Artifact view shows the page beside the chat, reads `1 of 3`, and steps to the video and `chart.svg` with `Next`. The other two cards aren't in it: `notes.md`, behind `1 more`, opens a File pane and `Secondary rate limits` your browser.

## Gotchas

- `Show in folder`, and links that open in a default app, open real windows on the user's desktop. Check the button in a screenshot without clicking it.
- The Thread writes `poller.log` as a 10 MB file in its worktree, so its Changes show it too.
