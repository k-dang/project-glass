# Docker Sandboxes

A [Sandbox provider Plugin](../../packages/plugin/README.md) that runs Claude Code Threads in
[Docker cloud sandboxes](https://docs.docker.com/sandboxes-cli/cloud/). Each Thread gets its own
Sandbox with 4 CPUs and 8 GB, named `glass-` and a random id.

## Logins

The Plugin runs Docker's `sbx` command, which must be on your `PATH`. Sign in once:

```sh
sbx login
sbx --cloud secret set anthropic --oauth
sbx --cloud secret set github
```

- **Claude**: your Claude subscription, through a browser sign-in.
- **GitHub**: a token for cloning, pushing, and `gh` in the Sandbox. Every cloud sandbox on your Docker
  account can use it, so make it a fine-grained one limited to the repositories you work on.

Docker adds both to requests as they leave a Sandbox, so Claude Code, git, and `gh` inside it hold
only placeholders. A Sandbox gets the logins that were stored when it was created.

Your cloud network policy (`sbx --cloud policy ls`) has to allow, on port 443, `registry.npmjs.org`,
`github.com`, `api.github.com`, Claude's hosts, and whatever else your repositories need.

## Install

Copy this folder into Glass's plugins folder, then restart Glass. It has no dependencies to install.
Run from the repository root:

```sh
mkdir -p ~/.project-glass/plugins
cp -r examples/docker-sandboxes ~/.project-glass/plugins/
```

```powershell
New-Item -ItemType Directory -Force ~/.project-glass/plugins
Copy-Item -Recurse -Force examples/docker-sandboxes ~/.project-glass/plugins/
```

## How it behaves

- Docker bills each Sandbox while it runs, and pauses it after an hour, keeping its files and
  processes. Glass wakes it again when it reconnects, so while Glass is open every Thread's Sandbox
  keeps running, idle ones too. After you close Glass, each pauses within an hour.
- A Turn that was running when its Sandbox paused continues once it wakes. With Glass open that
  takes a minute or two, and Glass shows the Turn as cut off until then.
- The Sandbox has no Node of its own for your project: the Plugin installs one only for the agent
  host.
- After a Glass upgrade that changes how Glass talks to the agent host, Glass has the Plugin replace
  the host in each Sandbox; a Turn that was running is cut off.
- Removing the Thread deletes the Sandbox.

## Check it

1. Start a Claude Code Thread in Docker Sandboxes, pick Haiku, and send
   `Use bash to run: echo TOOL_OK && git status -sb && gh api user --jq .login`. The reply shows
   `TOOL_OK`, the Thread's branch, and your GitHub login.
2. Run `sbx --cloud stop` with the Sandbox's name from `sbx --cloud ls`. Within two minutes Glass
   reconnects; send another message and it answers.
3. Remove the Thread and confirm `sbx --cloud ls` no longer lists its Sandbox.
