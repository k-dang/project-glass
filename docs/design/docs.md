# Docs: finished writing a Lead's work leaves behind

Status: built.

## Problem

A Lead can ask a Thread to investigate something, but the findings have no good home:

- The Thread's final reply goes away with the Thread.
- A file committed on its branch leaves a branch, and maybe a PR, behind every investigation.
- A Note goes away with the Lead. A Lead keeps at most 50, and none can be deleted on its own.

The Lead's instructions also don't say what an investigation, or work that should end in a PR, must
deliver.

## What a Doc is

A **Doc** is a finished piece of writing for the user, such as an investigation's findings. Glass keeps
it as a markdown file on this device, outside any repository. It stays after the Thread that wrote it
and its Lead are gone, until the user deletes the file.

A **Note** is still what a Lead and its Threads need to keep knowing. It is kept current by
overwriting, and goes away with the Lead. Notes don't change.

## Where Docs live

`<Glass data folder>/docs/<name>.md`, in one folder that all Leads share.

There is no folder per Lead. Leads can be renamed and can share a name, and a new Lead should find
what a retired one left.

The files are the only record: no table and no migration. The user can open, edit, search or delete
them outside Glass.

## Tools

For a Lead and the Threads it started, in a Sandbox or on this device. Glass reads and writes the
files, because a Thread in a Sandbox can't see this device's disk and Codex can't always write outside
its worktree.

| Tool              | Takes                                     | Gives                                                              |
| ----------------- | ----------------------------------------- | ------------------------------------------------------------------ |
| `save_glass_doc`  | `name`, `text`, `replace` (default false) | The Doc's name and full path                                       |
| `read_glass_doc`  | `name`                                    | The text, name and full path                                       |
| `list_glass_docs` | nothing                                   | Each Doc's name, path, size and when it last changed, newest first |

- A name is lowercase words joined by hyphens, up to 100 characters, such as
  `sandbox-reconnect-causes`. This keeps every path inside the folder.
- Saving under a name already taken is refused unless `replace` is true, so one Lead doesn't overwrite
  another's Doc by accident.
- A Doc holds up to 100,000 characters.
- The save tool's description says Glass keeps the Doc, not the repository, so agents don't confuse it
  with a repository's own `docs/` folder.

## What the Lead is told

Added to `leadInstructions`:

- **Work that should end in a PR:** the task says the work isn't finished until the branch is pushed and
  the PR is open. If the Thread can't open one, it says why.
- **An investigation:** the task says to change no code, and to end with the answer, the evidence for it
  with file and line references, and what is unproven or still open. When that takes more than a few
  lines, the Thread saves it as a Doc and replies with the short answer and the Doc's name.
- The Lead reads the Doc and spot-checks its evidence before telling the user, then gives the short
  answer and the Doc's path.

These are instructions, not checks. Glass does not enforce them.

## Changes

- `apps/server/src/GlassDocs.ts`: list, read and save. Saves go through `WriteLock.step`.
- `apps/server/src/mcp/docTools.ts`: the three tools, for Threads only, refusing a Thread that is
  neither a Lead nor started by one.
- `apps/server/src/agentHost/leadInstructions.ts`: the text above.
- `GLOSSARY.md`: **Doc**, and a line in **Notes** that sets the two apart.
- ADR 0022: why Docs are files that Glass serves, while Notes stay in the database.

Tests cover a save and read by a started Thread, a refused name, a taken name with and without
`replace`, and a Doc that is still there after its Lead is retired.

## Left out

- A Docs view in Glass, or links that open a Doc. The reply gives the path.
- A delete tool. The user deletes files.
- Docs for the Global chat, or for Threads no Lead started.
- Investigate and implement templates, or an expected result stored on an Issue.
