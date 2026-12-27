# The backend log is one line per unit of work

**Decision.** Every log line is JSON, and each unit of work (an RPC or HTTP route, a background job, a Turn)
writes one wide event when it ends, with its outcome, duration, error and every ID it touched. Other lines
carry their unit's trace ID.

**Why.** "Why did this Tour fail?" meant reading scattered warnings in order and guessing which belonged
together. Now `jq` answers it from one file.

- **Say what went wrong in full.** The log never leaves the user's machine, so errors keep their messages
  and nested causes.
- **Credentials are the one thing kept out.** Finished lines are searched for every secret given to
  `hideFromLog`. That covers the file only: treat an OpenTelemetry collector's output as private.

## Accepted costs

- A Turn cut off by a crash can be recorded twice, so count Turns by their last line per `turn_id`.

## Rejected

- **Structured lines without units**: one failure still spreads over many lines.
- **Only exporting over OpenTelemetry**: needs a collector the user doesn't run. It is available beside the
  file for profiling.
- **Sampling**: a desktop app writes few enough to keep them all.

## Revisit when

- The log rotates out events a report needs.
- Glass gets a release version worth stamping on each line.
