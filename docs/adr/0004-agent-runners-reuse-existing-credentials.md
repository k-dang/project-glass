# Agent runners reuse existing credentials through the Claude Code and pi CLIs

The user chooses Claude Code or the pi CLI for each agent task (Tours, Ask, and Agent reviews, which
run as a Thread's first Turn, ADR 0010). Both
reuse the user's existing credentials through their installed CLI, so Glass adds no API-key store or
authentication setup, and tasks can use any model the user's own pi lists, including providers only
a fork of pi adds, such as a company LiteLLM gateway.

Glass validates each answer against the task's schema itself. It checks only the requested runner
and reports its failure rather than falling back to the other, so an answer never quietly comes from
a model the user didn't choose.

Four constraints of these CLIs shape the runners and aren't obvious from their documentation:

- Some endpoint security tools kill processes with arguments over about 1,000 characters, so
  instructions and PR material stay out of argv. Claude Code gets a schema through `--json-schema`,
  which makes it return a matching answer, only when the schema fits under that limit once quoted
  for the command line, where a `.cmd` launcher's escaping can double it; a longer one goes in the
  prompt, as it always does for pi.
- pi exits 0 even when the provider rejects the request, so success comes from its final message,
  not its exit code. An unknown model ID also only warns, so Glass checks the model against pi's
  list first.
- Claude Code refuses a flag it doesn't know, or a missing login, with a non-zero exit before it calls
  the model, so a version without the restrictions can't run a task unrestricted and Glass checks
  neither first.
- Claude Code's `--bare` can't reuse the CLI's OAuth or keychain credentials, so Glass doesn't use
  it.

## Considered options

- **Pi's SDK in a disposable worker process**: needs no installed `pi` and controls the model
  request directly, but it knows only upstream pi's providers, can't read a checkout without tools
  of Glass's own, and needs its own build entry and process protocol. pi Threads already need
  the installed `pi` (ADR 0007), so Glass dropped it for the pi CLI.

## Revisit when

- Glass needs to work for users without either CLI installed.
- A CLI stops exposing what the runners need, such as restricted tools or a machine-readable result.
