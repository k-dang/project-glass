# The backend log is one line per unit of work

The backend log used to hold Effect's default text output: about a hundred scattered warnings such
as "Couldn't save a Thread", mostly without saying which Thread, Turn or PR. Answering
"why did this Tour fail?" meant reading the log in order and guessing which lines belonged together.

Now every line is JSON, and each unit of work (an RPC or HTTP route, a background job such as a
Tour, a Turn) writes one wide event when it ends with everything known about it: outcome, duration,
error, the IDs it touched, and the runner and model. Log lines carry their unit's trace ID, so `jq`
can answer "failed Turns on pi this week, by error" from one file. The events are Effect spans
written by a small tracer, so existing `Effect.fn` spans write nothing to the file. The agent host
writes logs but no units: its calls are already part of the backend's, and a unit per journal
acknowledgement would bury them.

Jobs opt in with `withUnit`, and `annotateUnit` adds what a unit learns along the way. An HTTP unit
keeps its method, route template and status. Its URL and headers stay out, since request logging is
off.

Glass has one user and the log never leaves their machine, so a line says what went wrong in full. A
failure records its tag and message, followed by the messages of its nested causes, because a
`SqlError` or a rejected promise names the real problem only there. It also keeps a `reason` such as
`unusable-output`. A defect records its pretty cause. An uncaught renderer error records its name,
message and stack. Agents' error output is logged as they wrote it.

Credentials are the one thing kept out. An error message can carry a request's URL, and with it the
launch token, so the finished line is searched for each secret passed to `hideFromLog` before it is
written: the launch token, the token of each Sandbox's agent host, and the bearer each agent uses
for Glass's tools. The user part of any URL is hidden too, because git names it when it can't sign
in to a remote whose URL holds a token.

The desktop accepts diagnostics over the backend's private Electron message channel. An agent
host can outlive the desktop. It reopens the log path for each warning so it follows rotation
across launches. If that write fails, the agent continues. A standalone process still writes
diagnostics to its standard streams.

A Dogfood report copies the log as it is.

## Considered options

- **Structured logging without units**: JSON lines with IDs annotated, but still one line per log
  call, so a single failure is still spread across lines that have to be joined.
- **Export spans over OpenTelemetry instead**: needs a collector the user doesn't run. The question
  being answered is about one person's machine, and one file is enough. Developers profiling the
  backend do run one, so when the standard `OTEL_*` variables ask for it every span and log line
  also goes there over OTLP, alongside the file. `hideFromLog` covers only the file, so keep the
  launch token redacted in the HTTP tracer and treat collector output as private.
- **Sample the events**: a desktop app writes few enough to keep them all.

## Consequences

A Turn starts and ends in different fibers, and one cut off by a crash is recorded again if its
real end arrives later, so count Turns by their last line per `turn_id`.

## Revisit when

- The log rotates out the events needed to diagnose a report, since it rotates at 5 MB.
- Glass gets a release version worth stamping on each line, since `0.0.0` says nothing yet.
