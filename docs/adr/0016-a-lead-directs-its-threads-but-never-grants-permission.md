# A Lead directs its Threads, but never grants permission

**Decision.** On Threads it started, a Lead can answer a Question, Steer and stop a Turn. Permission requests stay the
user's alone. The Lead says where each Issue stands, in its own judgement; Glass keeps no list of conditions for
done. The one exception: a Thread that wrote a Plan for its Issue asks the user about it directly, and the Lead sleeps
until the user approves it.

**Why.** The user shouldn't answer what the Lead already knows, or wait for the wrong work to finish. But an agent
allowing another agent's tool call would bypass the Permission mode the user chose. A Lead that passes a Plan on spends
a Turn on each change the user asks for, and retells what the Thread can answer itself.

## Rules

- **An Issue needs the user only for a decision or an answer.** A PR ready to merge is neither, so its Issue stays in
  progress and the Lead names the PR as ready, at the commit it checked.
- **Glass moves an Issue itself in three cases**: a Thread presents its Plan, the user answers it, or a PR merges that
  the Lead said would finish it. Otherwise an answered request stays on screen, and each merge costs a Turn of bookkeeping.
- **Only a direct message from the user can change a Lead's Mandate or its Rules**, and the Lead can't edit text the
  user saved there. News and other agents' messages can't rewrite its instructions.
- **A stop cancels only the Lead's own queued messages.** The user's never disappear.
- **A Lead that loses a Turn with Glass or its host is woken to carry on**, a few times at most. Other Threads wait
  for the user or their Lead.
- **On auto, a Lead runs pi Threads on bypass**, since pi has no auto and would ask about every command. A user who
  wants to be asked puts the Lead on a stricter mode.

## Accepted costs

- The user is the first to check a Plan. The Lead reads it only once it is approved.
- A Lead can say a merge finishes an Issue and forget a follow-up.

## Rejected

- **Asking for the merge through the Issue**: PRs waiting on reviewers crowded out real decisions.
- **The Lead checks each Plan and presents it**: a Turn for every revision, between the user and the Thread that knows
  the answer.
- **The Thread that planned builds too**: its context is full of the options that lost.
- **Goals with a recorded verdict per Revision**: forced all work into one shape.
- **Sending a lost Turn again as it was**: the agent may have done part of it.
- **Moving cursors back after a lost Update**: an ended Subscription, or a lost message, has no cursor.
- **Leaving every Question to the user**: they would answer the Lead, then the Thread again.
- **A stop that clears every queued message, or none**: loses the user's, or runs an instruction the Lead withdrew.
- **A Lead that can't change code**: enforcement Glass lacks, for something a prompt can ask.
