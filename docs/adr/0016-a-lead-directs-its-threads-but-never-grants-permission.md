# A Lead directs its Threads, but never grants permission

**Decision.** On Threads it started, a Lead can answer a Question, Steer and stop a Turn. Permission requests stay the
user's alone. The Lead's Threads are its only record of work. Beside them Glass saves only what waits for the
user's answer and which Reports the user has read, and reads the rest from the Thread and GitHub. What has to wait is in the Lead's Notes. The Lead does the
asking, except that a Thread that wrote a Plan asks the user about it directly, and the Lead sleeps until the user
approves it.

**Why.** The user shouldn't answer what the Lead already knows, or wait for the wrong work to finish. But an agent
allowing another agent's tool call would bypass the Permission mode the user chose. A Lead that passes a Plan on spends
a Turn on each change the user asks for, and retells what the Thread can answer itself. A second record beside each Thread had to be filed, linked and closed for
every piece of work, and mostly repeated what the Thread and its PR already said. So did a standing that
the Lead set on each Thread: it needed rules to keep it true, and only the question in it told the user something new.

## Rules

- **A Lead asks the user only for a decision or an answer it can't settle itself.** What the user's words, its Notes,
  the code or a sensible default settle, it decides, and says what it picked. A PR to merge is neither, so the Lead
  reports that it reviewed one. Every question goes to Needs you, with or without a Thread, since a reply is
  easily read past.
- **A Lead's chat shows its reply only to what the user typed.** What it writes in an Update waits in Needs you as a
  Report until the user marks it read, and what it writes after an answer is folded. Otherwise the chat becomes a feed of
  notifications.
- **A Lead settles only the Threads it started**, once their work is finished without a PR to merge. A merge settles the
  others.
- **Only a direct message from the user can change a Lead's Mandate or its Rules**, and the Lead can't edit text the
  user saved there. News and other agents' messages can't rewrite its instructions.
- **A stop cancels only the Lead's own queued messages.** The user's never disappear.
- **A Lead that loses a Turn with Glass or its host is woken to carry on**, a few times at most. Other Threads wait
  for the user or their Lead.
- **On auto, a Lead runs pi Threads on bypass**, since pi has no auto and would ask about every command. A user who
  wants to be asked puts the Lead on a stricter mode.

## Accepted costs

- The user is the first to check a Plan. The Lead reads it only once it is approved.
- A Lead sometimes picks wrong where it could have asked. The user sees what it picked, and still merges the PR.
- Every merge costs the Lead a Turn, since only the Lead remembers what waited for it. A Lead that forgets loses that work
  until the user asks.
- Work spread over several Threads has no record that joins them; the Lead's chat and Notes do.
- Nothing shows which commit the Lead reviewed, so what a Report said of a PR still stands after a new push.
- A Thread that its Lead forgot shows as Finished, and nothing calls it out.

## Rejected

- **Issues, a numbered record of each piece of work that Threads belong to**: bookkeeping on every Turn for what the
  Thread already shows.
- **Threads saved before they start, with what they wait for**: rarely needed, and every rule about Threads had to cover one
  that doesn't exist yet.
- **A standing on each Thread, set by the Lead**: open, closed or needing the user, with the PR it had checked. The
  Lead spent calls on it, and Glass had to correct it after every push, merge and message.
- **Flagging a Thread nothing works on**: it took most of the rules about what a Lead will still hear, for something
  the user can see in the list.
- **Keeping a PR in Needs you until it merges**: PRs waiting on reviewers crowded out real decisions. A Report of one
  leaves once it is read.
- **Counting a Report as read once the Lead's chat is seen**: it would leave Needs you unread.
- **The Lead checks each Plan and presents it**: a Turn for every revision, between the user and the Thread that knows
  the answer.
- **The Thread that planned builds too**: its context is full of the options that lost.
- **Goals with a recorded verdict per Revision**: forced all work into one shape.
- **Sending a lost Turn again as it was**: the agent may have done part of it.
- **Moving cursors back after a lost Update**: an ended Subscription, or a lost message, has no cursor.
- **Leaving every Question to the user**: they would answer the Lead, then the Thread again.
- **A stop that clears every queued message, or none**: loses the user's, or runs an instruction the Lead withdrew.
- **A Lead that can't change code**: enforcement Glass lacks, for something a prompt can ask.
