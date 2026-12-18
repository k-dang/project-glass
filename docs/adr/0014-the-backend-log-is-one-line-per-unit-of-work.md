# The backend log is one line per unit of work

The backend log used to hold Effect's default text output: about a hundred scattered warnings such
as "Couldn't save a Thread", mostly without saying which Thread, Turn or PR. Answering
"why did this Tour fail?" meant reading the log in order and guessing which lines belonged together.

Now every line is JSON, and each unit of work (an RPC or HTTP route, a background job such as a
Tour, a Turn) writes one wide event when it ends with everything known about it: outcome, duration,
error, the IDs it touched, the runner and a model fingerprint. Log lines carry their unit's trace ID, so `jq`
can answer "failed Turns on pi this week, by error" from the one file a user attaches to a bug
report. The events are Effect spans written by a small tracer, so existing `Effect.fn` spans write
nothing to the file. The agent host writes logs but no units: its calls are already part of the
backend's, and a unit per journal acknowledgement would bury them.

Glass projects each unit into the fields a bug report needs. Jobs opt in with `withUnit`.
`annotateUnit` and `recordUnit` accept a schema of IDs, counts, choices and durations. Other span
attributes stay out of the file. Validation drops individual malformed fields. A custom model name
is unrestricted text, so `model_hash` holds the first 16 hexadecimal digits of its SHA-256 digest.
This lets reports group identical choices across launches. Someone who knows a likely model name
can compute its fingerprint. Only 16- or 32-digit hexadecimal trace IDs survive.

RPC names come from the registered methods. HTTP units keep the
method, matched route template and status. A request URL can include the launch token and user
data. Tool calls identify a caller and tool only after authorization and registration.

A failure records its recognized category and, when available, a known reason such as
`unusable-output`. Unknown error tags and defects get fixed categories. Error messages and stacks
can contain prompts, diffs, credentials and transcripts.

Ordinary log entries carry a fixed description and fields defined at their call boundary. A
storage error can report a known system code. A process can report an exit code or which expected
flags were missing. Neither the process output nor an arbitrary Effect message or annotation goes
into the file. Unclassified calls retain the level and trace ID so they are visible for diagnosis.
Keep user-facing details in the application error.

An uncaught renderer error can contain user text in its name, message, stack or rejection value.
The renderer reports a fixed category and the browser's line and column when available. Its
remount reports identify the view and carry only a Thread ID or PR reference as the key.

The desktop accepts diagnostics over the backend's private Electron message channel. An agent
host can outlive the desktop. It reopens the log path for each warning so it follows rotation
across launches. If that write fails, the agent continues. A standalone process still writes
diagnostics to its standard streams.

A Dogfood report copies complete `glass/1` records through the diagnostic schema. That keeps
older entries, ordinary process output and unknown fields out of the attachment. The format
identifies records from these writers. It cannot authenticate a file someone edited locally.
The screenshot, settings, note and selected work in the report are private by design.

## Considered options

- **Structured logging without units**: JSON lines with IDs annotated, but still one line per log
  call, so a single failure is still spread across lines that have to be joined.
- **Export spans over OpenTelemetry instead**: needs a collector the user doesn't run. The question
  being answered is about one person's machine, and one file is enough. Developers profiling the
  backend do run one, so when the standard `OTEL_*` variables ask for it every span and log line
  also goes there over OTLP, alongside the file. Those developer traces can include request URLs,
  span attributes and exception details that the file omits. Keep the launch token redacted in
  the HTTP tracer and treat collector output as private.
- **Sample the events**: a desktop app writes few enough to keep them all.

## Consequences

A Turn starts and ends in different fibers, and one cut off by a crash is recorded again if its
real end arrives later, so count Turns by their last line per `turn_id`.

## Revisit when

- The log rotates out the events needed to diagnose a report, since it rotates at 5 MB.
- Glass gets a release version worth stamping on each line, since `0.0.0` says nothing yet.
