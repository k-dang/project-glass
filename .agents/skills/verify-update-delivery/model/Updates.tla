-------------------------------- MODULE Updates --------------------------------
EXTENDS Naturals, FiniteSets, TLC

CONSTANTS Subscribers, GlobalChat, RunAtOnce, GivesUpAfter, MaxEvents, MaxMessages, MaxRestarts, Broken

VARIABLES
    logged,
    wakes,
    ends,
    comments,
    cursor,
    subscribed,
    count,
    afterNewMessage,
    turn,
    queued,
    unsaved,
    tracked,
    messages,
    restarts,
    told,
    toldTwice,
    lost,
    cutIn,
    dropped,
    streak,
    wokenSettled,
    keptSettled

vars == <<logged, wakes, ends, comments, cursor, subscribed, count, afterNewMessage, turn, queued, unsaved,
          tracked, messages, restarts, told, toldTwice, lost, cutIn, dropped, streak, wokenSettled,
          keptSettled>>

log == <<logged, wakes, ends, comments>>
ghosts == <<told, toldTwice, lost, cutIn, dropped, streak, wokenSettled, keptSettled>>
bounds == <<messages, restarts>>

Mutant(name) == name \in Broken

Init ==
    /\ logged = [t \in Subscribers |-> 0]
    /\ wakes = [t \in Subscribers |-> {}]
    /\ ends = [t \in Subscribers |-> {}]
    /\ comments = [t \in Subscribers |-> {}]
    /\ cursor = [t \in Subscribers |-> 0]
    /\ subscribed = [t \in Subscribers |-> TRUE]
    /\ count = [t \in Subscribers |-> 0]
    /\ afterNewMessage = [t \in Subscribers |-> FALSE]
    /\ turn = [t \in Subscribers |-> "idle"]
    /\ queued = [t \in Subscribers |-> FALSE]
    /\ unsaved = [t \in Subscribers |-> 0]
    /\ tracked = {}
    /\ messages = 0
    /\ restarts = 0
    /\ told = [t \in Subscribers |-> {}]
    /\ toldTwice = FALSE
    /\ lost = FALSE
    /\ cutIn = FALSE
    /\ dropped = FALSE
    /\ streak = [t \in Subscribers |-> 0]
    /\ wokenSettled = FALSE
    /\ keptSettled = FALSE

Idle(t) == turn[t] = "idle" /\ ~queued[t]

Running == {t \in Subscribers : turn[t] = "update"}

Pending(t) == IF subscribed[t] THEN {e \in 1..logged[t] : e > cursor[t]} ELSE {}

CommentWaits(t) == Pending(t) \cap comments[t] # {}

Count(t) ==
    IF afterNewMessage[t] \/ (CommentWaits(t) /\ ~Mutant("IgnoreComments")) THEN 0
    ELSE IF Mutant("CommentsNeverCount") /\ comments[t] # {} THEN 0
    ELSE count[t]

\* A Settled Thread still hears only that its PR merged or closed.
Owed(t, settled) == Pending(t) \cap (IF settled THEN ends[t] ELSE wakes[t])

\* standingOf in apps/server/src/updateDelivery.ts: the Events it would tell.
Asked(t, settled) ==
    IF settled /\ Mutant("SettledHearsNothing") THEN {}
    ELSE Owed(t, settled /\ ~Mutant("SettledHearsEverything"))

GaveUp(t, settled) == ~settled /\ Asked(t, settled) # {} /\ Count(t) >= GivesUpAfter

\* deliver in apps/server/src/Subscriptions.ts deletes a Subscription that Ends.
SubscribedAfter(t, settled) ==
    [subscribed EXCEPT ![t] =
        /\ @
        /\ Pending(t) \cap ends[t] = {}
        /\ settled /\ Pending(t) # {} => Mutant("UnaskedEventKeepsSubscription") /\ Pending(t) \cap wakes[t] = {}]

SlotFree ==
    \/ Mutant("IgnoreLimit")
    \/ Cardinality(IF Mutant("CountRunningInMemory") THEN tracked ELSE Running) < RunAtOnce

\* A read of the PR mirror records an Event: of a kind the Subscription didn't ask for, of one it
\* did, or, for a Thread, the PR merging or closing, which it asked for. Events after the
\* Subscription ended are before the cursor of any new one.
RecordEvent(t) ==
    /\ subscribed[t]
    /\ logged[t] < MaxEvents
    /\ logged' = [logged EXCEPT ![t] = @ + 1]
    /\ \/ UNCHANGED <<wakes, ends>>
       \/ /\ wakes' = [wakes EXCEPT ![t] = @ \cup {logged[t] + 1}]
          /\ \/ UNCHANGED ends
             \/ t \notin GlobalChat /\ ends' = [ends EXCEPT ![t] = @ \cup {logged[t] + 1}]
    /\ UNCHANGED <<comments, cursor, subscribed, count, afterNewMessage, turn, queued, unsaved,
                   tracked, bounds, ghosts>>

\* The user comments on the PR on GitHub, and a read of the mirror records it, whether or not the
\* Subscription asked for comments.
RecordUserComment(t) ==
    /\ subscribed[t]
    /\ logged[t] < MaxEvents
    /\ messages < MaxMessages
    /\ messages' = messages + 1
    /\ logged' = [logged EXCEPT ![t] = @ + 1]
    /\ \/ UNCHANGED wakes
       \/ wakes' = [wakes EXCEPT ![t] = @ \cup {logged[t] + 1}]
    /\ comments' = [comments EXCEPT ![t] = @ \cup {logged[t] + 1}]
    /\ UNCHANGED <<ends, cursor, subscribed, count, afterNewMessage, turn, queued, unsaved,
                   tracked, restarts, ghosts>>

\* Moving the cursor past Events, or ending the Subscription, without telling them.
PassOver(t, settled) ==
    /\ cursor' = [cursor EXCEPT ![t] = logged[t]]
    /\ subscribed' = SubscribedAfter(t, settled)
    /\ lost' = (lost \/ Owed(t, settled) # {})
    /\ keptSettled' = (keptSettled \/ (settled /\ subscribed'[t]))
    /\ count' = IF Mutant("ForgetPassedOverComment") THEN count ELSE [count EXCEPT ![t] = Count(t)]
    /\ streak' = IF CommentWaits(t) THEN [streak EXCEPT ![t] = 0] ELSE streak
    /\ UNCHANGED <<log, afterNewMessage, turn, queued, unsaved, tracked, bounds, told,
                   toldTwice, cutIn, dropped, wokenSettled>>

DecideQuiet(t, settled) ==
    /\ Pending(t) # {}
    /\ Asked(t, settled) = {}
    /\ PassOver(t, settled)

DecidePassOverWhileGivenUp(t, settled) ==
    /\ Mutant("PassOverWhileGivenUp")
    /\ GaveUp(t, settled)
    /\ PassOver(t, settled)

DecidePassOverWhileWaiting(t, settled) ==
    /\ Mutant("PassOverWhileWaiting")
    /\ Asked(t, settled) # {}
    /\ ~GaveUp(t, settled)
    /\ ~SlotFree
    /\ PassOver(t, settled)

\* An Update carries the pending Events of the kinds the Subscription asked for; the cursor moves
\* past the rest untold. Waking a Lead that lost a Turn, or sending again an Update its agent never
\* got, starts one too, also when its Subscription tells nothing or gave up, and a Subscription that
\* gave up then keeps its Events. What it tells again isn't counted here.
\* An Update to a Settled Thread isn't counted: it ends the Subscription.
StartUpdate(t, settled, wake) ==
    LET carried == IF GaveUp(t, settled) THEN {} ELSE Asked(t, settled)
        delivers == ~GaveUp(t, settled) \/ Mutant("WakePassesOverHeldEvents")
        more == IF carried # {} /\ ~settled THEN 1 ELSE 0
    IN
    /\ carried # {} \/ wake
    /\ SlotFree
    /\ turn' = [turn EXCEPT ![t] = "update"]
    /\ tracked' = IF Mutant("CountRunningInMemory") THEN tracked \cup {t} ELSE tracked
    /\ IF Mutant("RecordCursorAfterStart")
          THEN /\ unsaved' = [unsaved EXCEPT ![t] = logged[t]]
               /\ UNCHANGED <<cursor, subscribed>>
          ELSE /\ cursor' = [cursor EXCEPT ![t] = IF delivers THEN logged[t] ELSE @]
               /\ subscribed' = IF delivers THEN SubscribedAfter(t, settled) ELSE subscribed
               /\ UNCHANGED unsaved
    /\ count' = [count EXCEPT ![t] = Count(t) + (IF Mutant("NeverCount") THEN 0 ELSE more)]
    /\ afterNewMessage' = [afterNewMessage EXCEPT ![t] = @ /\ carried = {}]
    /\ told' = [told EXCEPT ![t] = @ \cup carried]
    /\ toldTwice' = (toldTwice \/ carried \cap told[t] # {})
    /\ lost' = (lost \/ (delivers /\ ~(Owed(t, settled) \subseteq carried)))
    /\ cutIn' = (cutIn \/ ~Idle(t))
    /\ streak' = [streak EXCEPT ![t] = (IF CommentWaits(t) /\ delivers THEN 0 ELSE @) + more]
    /\ wokenSettled' = (wokenSettled \/ (settled /\ ~(carried \subseteq ends[t])))
    /\ keptSettled' = (keptSettled \/ (settled /\ Pending(t) # {} /\ subscribed'[t]))
    /\ UNCHANGED <<log, queued, bounds, dropped>>

\* A Thread can become Settled by itself, or stop being Settled, between any two decisions. The
\* Global chat and a Lead never are.
Decide(t) ==
    /\ Idle(t) \/ Mutant("SkipIdleCheck")
    /\ \E settled \in IF t \in GlobalChat THEN {FALSE} ELSE BOOLEAN :
           \/ DecideQuiet(t, settled)
           \/ DecidePassOverWhileGivenUp(t, settled)
           \/ DecidePassOverWhileWaiting(t, settled)
           \/ StartUpdate(t, settled, FALSE)
           \/ StartUpdate(t, settled, TRUE)

\* settle in apps/server/src/Threads.ts: settling a Thread by hand ends its Subscriptions, dropping
\* what they still had to tell.
YouSettle(t) ==
    /\ t \notin GlobalChat
    /\ subscribed[t]
    /\ subscribed' = [subscribed EXCEPT ![t] = FALSE]
    /\ UNCHANGED <<log, cursor, count, afterNewMessage, turn, queued, unsaved, tracked, bounds,
                   ghosts>>

RecordCursorLate(t) ==
    /\ unsaved[t] # 0
    /\ cursor' = [cursor EXCEPT ![t] = unsaved[t]]
    /\ unsaved' = [unsaved EXCEPT ![t] = 0]
    /\ UNCHANGED <<log, subscribed, count, afterNewMessage, turn, queued, tracked, bounds, ghosts>>

MessageReaches(t) ==
    /\ afterNewMessage' =
           IF Mutant("IgnoreMessages") THEN afterNewMessage
           ELSE [afterNewMessage EXCEPT ![t] = TRUE]
    /\ streak' = [streak EXCEPT ![t] = 0]
    /\ UNCHANGED <<told, toldTwice, lost, cutIn, dropped, wokenSettled, keptSettled>>

SendMessage(t) ==
    /\ messages < MaxMessages
    /\ messages' = messages + 1
    /\ Idle(t)
    /\ turn' = [turn EXCEPT ![t] = "message"]
    /\ MessageReaches(t)
    /\ UNCHANGED <<log, cursor, subscribed, count, queued, unsaved, tracked, restarts>>

Steer(t) ==
    /\ messages < MaxMessages
    /\ messages' = messages + 1
    /\ turn[t] # "idle"
    /\ MessageReaches(t)
    /\ UNCHANGED <<log, cursor, subscribed, count, turn, queued, unsaved, tracked, restarts>>

QueueMessage(t) ==
    /\ messages < MaxMessages
    /\ messages' = messages + 1
    /\ ~Idle(t)
    /\ ~queued[t]
    /\ queued' = [queued EXCEPT ![t] = TRUE]
    /\ UNCHANGED <<log, cursor, subscribed, count, afterNewMessage, turn, unsaved, tracked,
                   restarts, ghosts>>

\* The Agent harness starts a Turn by itself, which is no message.
HarnessStartsTurn(t) ==
    /\ messages < MaxMessages
    /\ messages' = messages + 1
    /\ Idle(t)
    /\ turn' = [turn EXCEPT ![t] = "unprompted"]
    /\ afterNewMessage' =
           IF Mutant("UnpromptedCounts") THEN [afterNewMessage EXCEPT ![t] = TRUE]
           ELSE afterNewMessage
    /\ UNCHANGED <<log, cursor, subscribed, count, queued, unsaved, tracked, restarts, ghosts>>

QueuedMessageStarts(t) ==
    /\ queued[t]
    /\ queued' = [queued EXCEPT ![t] = FALSE]
    /\ turn' = [turn EXCEPT ![t] = "message"]
    /\ tracked' = tracked \ {t}
    /\ MessageReaches(t)
    /\ UNCHANGED <<log, cursor, subscribed, count, unsaved, bounds>>

TurnEnds(t) ==
    /\ turn[t] # "idle"
    /\ \/ /\ turn' = [turn EXCEPT ![t] = "idle"]
          /\ tracked' = tracked \ {t}
          /\ UNCHANGED <<log, cursor, subscribed, count, afterNewMessage, queued, unsaved, bounds,
                         ghosts>>
       \/ QueuedMessageStarts(t)

StoppedQueueStarts(t) ==
    /\ turn[t] = "idle"
    /\ QueuedMessageStarts(t)

\* A Turn whose agent host Glass didn't keep ends, and one on a kept host keeps running. An Update
\* to the Global chat is delivered again in the same Turn.
GlassRestarts ==
    /\ restarts < MaxRestarts
    /\ restarts' = restarts + 1
    /\ \E interrupted \in SUBSET {t \in Subscribers : turn[t] # "idle"} :
           /\ \A t \in interrupted :
                  t \in GlobalChat /\ turn[t] = "update" => Mutant("GlobalChatDoesNotRetry")
           /\ turn' = [t \in Subscribers |-> IF t \in interrupted THEN "idle" ELSE turn[t]]
           /\ dropped' = (dropped \/ \E t \in interrupted : t \in GlobalChat /\ turn[t] = "update")
    /\ unsaved' = [t \in Subscribers |-> 0]
    /\ tracked' = {}
    /\ count' = IF Mutant("RestartForgetsCount") THEN [t \in Subscribers |-> 0] ELSE count
    /\ UNCHANGED <<log, cursor, subscribed, afterNewMessage, queued, messages, told, toldTwice, lost,
                   cutIn, streak, wokenSettled, keptSettled>>

Next ==
    \/ \E t \in Subscribers :
           \/ RecordEvent(t)
           \/ RecordUserComment(t)
           \/ Decide(t)
           \/ YouSettle(t)
           \/ RecordCursorLate(t)
           \/ SendMessage(t)
           \/ Steer(t)
           \/ QueueMessage(t)
           \/ HarnessStartsTurn(t)
           \/ TurnEnds(t)
           \/ StoppedQueueStarts(t)
    \/ GlassRestarts

Spec == Init /\ [][Next]_vars

NeverCutsIn == ~cutIn

ToldOnce == ~toldTwice

NoneLost == ~lost

RunsAtMostTheLimit == Cardinality(Running) <= RunAtOnce

StopsAtTheLimit == \A t \in Subscribers : streak[t] <= GivesUpAfter

SettledHearsOnlyItsPullRequestEnd == ~wokenSettled

SettledEndsAtNextEvent == ~keptSettled

MessageLetsItTryAgain == \A t \in Subscribers : Idle(t) => Count(t) <= streak[t]

CommentLetsItTryAgain == \A t \in Subscribers : CommentWaits(t) => Count(t) = 0

GlobalChatUpdatesSurviveRestart == ~dropped
==============================================================================
