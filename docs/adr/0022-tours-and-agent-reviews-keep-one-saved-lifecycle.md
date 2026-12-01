# Tours and Agent reviews keep one saved lifecycle

Whether a Tour or an Agent review was being written lived only in memory, beside the saved output.
Glass came back from a restart with every job idle, so idle meant never started, finished,
cancelled, or lost when Glass quit, and readers guessed which from what was saved. A cancelled
re-review with an older review saved reported finished to the Global chat; one cancelled before any
review was written reported failed. Two booleans on the saved review, done and included in a
Started work update, hid it from the Inbox, and saving a newer review reset both.

Now each PR's Tour job and Agent review job has one lifecycle, saved in `pull_request_job` and
changed by one pure function from the event that happened: idle, waiting for a slot, running,
finished, done, failed with its reason, cancelled, or interrupted. Glass saves the status with every
change, and saves a finished one in the same transaction as the output. A job Glass reads back as
waiting or running belongs to a Glass that quit, so it loads as interrupted and reports as failed.
The Inbox lists an Agent review only while its job is finished; marking it done in the Inbox, or a
Started work update telling it, moves the job to done, and a newer review starts finished again.
Tours share the machine but never reach done.

The progress of a running job, its start time and runner, stays in memory: a restart never needs
it. Thread and checkout cleanup stays where it was. A review's Thread is removed when its run fails
or is cancelled, the replaced review's Thread after the new one is saved, and at startup Glass
removes the review Threads and checkouts no saved review keeps.

## Considered options

- **Status columns on `agent_reviews` and `tours`**: their output columns would turn nullable for
  a job that has run but written nothing, and the two tables would each carry the same lifecycle.
- **Lost on restart as failed with a reason**: a failure records what went wrong in the run and
  the runner it ran on. Glass quitting stops the run from outside and has no runner, so it would
  need a fake reason in the saved failure. Readers show it as a failure all the same, with one
  shared message.
- **Keeping done and included apart**: both only hide the review from the Inbox, and nothing reads
  either alone.
- **Saving progress too**: nothing reads it after a restart, since the job is interrupted by then.
