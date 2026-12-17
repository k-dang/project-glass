# Outside agents

An outside agent is a program Glass did not launch, such as Claude Code in a terminal. After you
approve it, it can read your pull requests, to-dos, and agents, start and message agents, start a
review, and request input under its approved name. Blocking requests appear in **Stopped on you**.
Requests the agent can leave with you while it works appear in **Waiting on you**.

The sign-in is an OAuth authorization code with PKCE. Glass listens on this computer only, so the
sign-in page opens here, in your browser, and asks you to answer in Glass. Glass shows the request
in the Inbox under Waiting on you, with the app's name and what it will be able to do. Only Glass's
window can approve it: any program on this computer can open the sign-in page, so the page itself
has no Approve button. Once you answer, the page sends your answer back to the app. A token from
that approval works on the MCP endpoint for 30 days. It does not work as a Thread Glass launched,
and it does not work on any other Glass route. Disconnect it in Settings → Outside agents.

## Connect Claude Code

Glass shows the MCP address in Settings → Outside agents. It looks like
`http://127.0.0.1:<port>/mcp`. Glass remembers that port and uses it again the next time it starts.
The address changes only when something else is already listening on the remembered port. In a
terminal:

```sh
claude mcp add --transport http glass http://127.0.0.1:<port>/mcp
claude mcp login glass
```

Claude Code opens the sign-in page in your browser. Approve the request in Glass's Inbox, then the
agent can call `request_input`. Answer in the Inbox.

`claude mcp login glass` is the sign-in step. If your Claude Code build uses a different command,
run `claude mcp --help` and use the login or authenticate command it lists for an HTTP server.

## What you are approving

Approving lets that app read your pull requests, to-dos, and agents, start and message agents,
start a review, request input, and have Glass read the changes in any git folder on this
computer it names, for you to read in the Inbox, until the token expires or you disconnect it.
Approve only a sign-in you just started. The request says where Glass will send the approval. That
address has to be on this computer (`127.0.0.1`, `localhost`, or `[::1]`). A request you leave
unanswered ends after 10 minutes.

## Request input

Threads, the Global chat and Outside agents can call `request_input` with a `title`, optional
`message`, a `type` and a required `blocking` flag. Use `question` for a written answer or optional
`choices`, `approval` for Approve or Deny, `action` for a manual step, and `review` for feedback.
Approving here answers the agent. Glass still checks permissions, merges and connection grants
through their own controls.

For example, an agent can send a design for review while it continues working.

```json
{
  "type": "review",
  "title": "Review the retry policy",
  "blocking": false,
  "attachments": [{ "name": "retry.md", "markdown": "# Retry policy\nRetry twice." }]
}
```

You can mix Markdown and images in the same request. A Thread can attach an image from
its own folder with `{"name":"checkout.png","path":"screenshots/checkout.png"}`. Any agent can
send an inline image with `name`, `mediaType` and `data`. Use `image/png`, `image/jpeg`, `image/gif`
or `image/webp` and send raw base64 without a data URL prefix. Each request accepts up to
four attachments and 8 MiB of image data in total. Send folder reviews separately.

Glass keeps the snapshot as sent. Click an image to zoom, pan or move between images.
Select a response and optionally add a comment.
Only Send returns it to the agent. A blocking call waits for the answer. A nonblocking call
returns Pending with a `requestId`. The originating agent calls `get_input_result` with that ID
to read the answer. Results expire one hour after completion. Quitting Glass clears requests and
results. Reviews and nonblocking requests default to an hour, other requests to ten minutes.
Set `timeoutSeconds` from 1 to 7200 to change the deadline.

## Check in on an agent's changes

An Outside agent requests a Check-in with `type` set to `review` and an absolute `folder` path.
Glass reads the changes itself, against where the branch
forked from its default branch (or the `baseRef` the agent passes), including uncommitted and
untracked files. Glass freezes them as they are, so your notes always match the code you read.

A new blocking Check-in brings Glass to the front. Nonblocking Check-ins and those already
waiting when Glass starts stay in the Inbox. Select one and choose **Read the changes**.
Select lines in the diff to leave Feedback notes, then choose **Send feedback** for
the agent to change the code, or **Approve** for it to carry on. Notes on an approval go to the
agent as guidance. The agent waits up to an hour, or the time it asks for, at most two hours. If it
stops waiting before you answer, your notes stay with the folder and come back on its next
Check-in.

To ask for a Check-in yourself, copy the [`glass-review`](glass-review/SKILL.md) folder into your
agent's skills folder: `~/.claude/skills/` for Claude Code, then type `/glass-review`, or
`~/.agents/skills/` for pi, then type `/skill:glass-review`. After Feedback, the agent addresses it
and stops; run the skill again when you want to read the new changes.
