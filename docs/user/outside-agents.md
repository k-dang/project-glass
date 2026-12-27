# Outside agents

An Outside agent is a program Glass didn't launch, such as Claude Code in a terminal. Once you approve it, it can
ask you things through Glass's Inbox and work with your Glass data under its own name.

## Connect Claude Code

Copy the MCP address from Settings → Outside agents, then run:

```sh
claude mcp add --transport http glass http://127.0.0.1:<port>/mcp
claude mcp login glass
```

Approve the request in Glass's Inbox. Only Glass's window can approve it, because any program on this computer can open
the sign-in page. If your Claude Code has no `login` command, look for the one `claude mcp --help` lists for an HTTP
server.

The address stays the same between launches unless something else has taken the port.

## What you are approving

Until the token expires after 30 days, or you disconnect it in Settings → Outside agents, the app can:

- read your pull requests, to-dos and agents
- start and message agents, and start a review
- request your input
- have Glass read the changes in any git folder it names, for you to read in the Inbox

Approve only a sign-in you just started. The request says where Glass will send the approval, which must be on this
computer. An unanswered sign-in ends after 10 minutes.

## Request input

An agent calls `request_input` with a `title`, a `type`, and whether it is `blocking`.

| `type`     | You give                                  |
| ---------- | ----------------------------------------- |
| `question` | A written answer, or one of its `choices` |
| `approval` | Approve or Deny                           |
| `action`   | Confirmation of a manual step             |
| `review`   | Feedback on attachments or a folder       |

```json
{
  "type": "review",
  "title": "Review the retry policy",
  "blocking": false,
  "attachments": [{ "name": "retry.md", "markdown": "# Retry policy\nRetry twice." }]
}
```

- **Blocking** calls wait for your answer. Others return a `requestId`, and the agent reads the answer with
  `get_input_result` within an hour of it.
- **Images** go in `attachments` with `name`, `mediaType` (PNG, JPEG, GIF or WebP) and raw base64 `data`. A request
  takes up to four attachments and 8 MiB of images.
- **Deadlines** are an hour for reviews and nonblocking requests and ten minutes otherwise. `timeoutSeconds` sets
  another, up to two hours.
- **Quitting Glass** clears requests and results.

Approving answers the agent. It doesn't grant a permission or merge anything in Glass.

## Check in on an agent's changes

A Check-in is a `review` request with an absolute `folder` path. Glass reads the changes itself, uncommitted and
untracked files included, against where the branch forked from its default branch or from the `baseRef` the agent gives.
It freezes them, so your notes always match the code you read.

1. Select the Check-in and choose **Read the changes**. A new blocking one brings Glass to the front.
2. Select lines to leave Feedback notes.
3. Choose **Send feedback** for the agent to change the code, or **Approve** for it to carry on with your notes as
   guidance.

Glass refuses a Check-in when the git config of the repository, or of one nested in it, defines a filter command, because
reading the changes would run it. That includes a repository set up with `git lfs install --local`. Filters in your global
git config, such as a normal Git LFS install, work.

If the agent stops waiting first, your notes stay with the folder and come back on its next Check-in.

To ask for a Check-in yourself, copy the [`glass-review`](glass-review/SKILL.md) folder into your agent's skills folder:

| Agent       | Folder              | Command               |
| ----------- | ------------------- | --------------------- |
| Claude Code | `~/.claude/skills/` | `/glass-review`       |
| pi          | `~/.agents/skills/` | `/skill:glass-review` |
