---------------------------- MODULE HostTurnStops ----------------------------
EXTENDS Naturals

CONSTANTS MaxTurns, MaxSteers, Broken

Steers == 1..MaxSteers

VARIABLES
    \* turnLoop's phase: Idle, Running, Stopping or Exited.
    loop,
    \* Who the Stopping phase's stop is by: "you" or "overBudget".
    stopBy,
    turn,
    \* Per steer: the Turn it was steered into, whether Claude Code read it, whether the
    \* Turn shows it, and whether Glass queued it again.
    inTurn,
    consumed,
    shown,
    requeued,
    \* Per steer: who a stop's hand-back dropped it from the Turn for: "none", "you" (your
    \* stop's caller), "overBudget" (the TurnEnded's steersNotTakenIn), or "nobody".
    handedBy,
    \* Per steer: its Turn's end is reported.
    over,
    \* The Turn's steers when the stop committed Stopping.
    heldAtStop,
    \* The Turn the last stop interrupted Claude Code for.
    interruptedTurn,
    \* The stop's forked cancel: "none", "sent" (interruptAll on its way), "answered"
    \* (Claude Code cancelled `cancelled`, the receipt is on its way back).
    cancel,
    cancelBy,
    cancelled,
    \* stop's caller on the host: "waiting" on the cancel fiber, or "none".
    handler,
    \* ThreadTurns.stop in Glass: "none", "waiting" for StopTurn's reply, or "gaveUp".
    glass,
    interruptInFlight,
    reply,
    replyInFlight,
    \* The over-budget stop's handedBack Deferred.
    obHanded,
    obDone,
    overBudgetStops,
    journalFull,
    \* settle saw a report come back full and hasn't run stopOverBudget yet.
    fullSeen,
    \* AgentEndsTurn committed and settle hasn't reported TurnEnded yet.
    endPending

vars == <<loop, stopBy, turn, inTurn, consumed, shown, requeued, handedBy, over, heldAtStop,
          interruptedTurn, cancel, cancelBy, cancelled, handler, glass, interruptInFlight, reply,
          replyInFlight, obHanded, obDone, overBudgetStops, journalFull, fullSeen, endPending>>

steerVars == <<inTurn, consumed, shown, requeued, handedBy, over>>
cancelVars == <<cancel, cancelBy, cancelled, interruptedTurn, heldAtStop>>
callVars == <<handler, glass, interruptInFlight, reply, replyInFlight>>
budgetVars == <<obHanded, obDone, overBudgetStops, journalFull, fullSeen>>

Mutant(name) == name \in Broken

Init ==
    /\ loop = "idle"
    /\ stopBy = "none"
    /\ turn = 0
    /\ inTurn = [s \in Steers |-> 0]
    /\ consumed = [s \in Steers |-> FALSE]
    /\ shown = [s \in Steers |-> FALSE]
    /\ requeued = [s \in Steers |-> FALSE]
    /\ handedBy = [s \in Steers |-> "none"]
    /\ over = [s \in Steers |-> FALSE]
    /\ heldAtStop = {}
    /\ interruptedTurn = 0
    /\ cancel = "none"
    /\ cancelBy = "none"
    /\ cancelled = {}
    /\ handler = "none"
    /\ glass = "none"
    /\ interruptInFlight = FALSE
    /\ reply = {}
    /\ replyInFlight = FALSE
    /\ obHanded = {}
    /\ obDone = FALSE
    /\ overBudgetStops = 0
    /\ journalFull = FALSE
    /\ fullSeen = FALSE
    /\ endPending = FALSE

Current(s) == inTurn[s] = turn /\ turn > 0 /\ ~over[s]

\* heldSteersOf: the steers the Turn's state still holds.
Held == {s \in Steers : Current(s) /\ ~shown[s] /\ handedBy[s] = "none"}

HoldsTurn == loop \in {"running", "stopping"}

\* The loop fiber runs one step at a time: settle finishes before the next input is taken.
LoopFree == ~fullSeen /\ ~endPending

\* begin in turnLoop, from startTurn. Glass starts no Turn while ThreadTurns.stop waits under
\* the Thread's lock. Bound: the last stop's cancel and its RPC messages are done first.
AgentStartsTurn ==
    /\ loop = "idle"
    /\ turn < MaxTurns
    /\ LoopFree
    /\ glass # "waiting"
    /\ cancel = "none"
    /\ ~interruptInFlight
    /\ ~replyInFlight
    /\ loop' = "running"
    /\ stopBy' = "none"
    /\ turn' = turn + 1
    /\ cancelled' = {}
    /\ heldAtStop' = {}
    /\ glass' = "none"
    /\ obHanded' = {}
    /\ obDone' = FALSE
    /\ overBudgetStops' = 0
    /\ UNCHANGED <<steerVars, interruptedTurn, cancel, cancelBy, handler, interruptInFlight, reply,
                   replyInFlight, journalFull, fullSeen, endPending>>

\* steer in turnLoop (refused unless Running) and claudeAdapter, from trySteer in ThreadTurns.
YouSteer(s) ==
    /\ loop = "running"
    /\ inTurn[s] = 0
    /\ inTurn' = [inTurn EXCEPT ![s] = turn]
    /\ UNCHANGED <<loop, stopBy, turn, consumed, shown, requeued, handedBy, over, cancelVars,
                   callVars, budgetVars, endPending>>

\* Claude Code takes in a priority prompt it hasn't cancelled.
AgentReadsSteer(s) ==
    /\ HoldsTurn
    /\ Current(s)
    /\ ~consumed[s]
    /\ s \notin cancelled
    /\ consumed' = [consumed EXCEPT ![s] = TRUE]
    /\ UNCHANGED <<loop, stopBy, turn, inTurn, shown, requeued, handedBy, over, cancelVars,
                   callVars, budgetVars, endPending>>

\* takeIn and showSteers in claudeTurn: a reply stamped with a held steer's uuid.
AgentAnswersSteer(s) ==
    /\ HoldsTurn
    /\ LoopFree
    /\ s \in Held
    /\ consumed[s]
    /\ shown' = [shown EXCEPT ![s] = TRUE]
    /\ fullSeen' = journalFull
    /\ UNCHANGED <<loop, stopBy, turn, inTurn, consumed, requeued, handedBy, over, cancelVars,
                   callVars, obHanded, obDone, overBudgetStops, journalFull, endPending>>

\* Any other output of a running Turn, reported to a full journal.
AgentWrites ==
    /\ HoldsTurn
    /\ LoopFree
    /\ journalFull
    /\ fullSeen' = TRUE
    /\ UNCHANGED <<loop, stopBy, turn, steerVars, cancelVars, callVars, obHanded, obDone,
                   overBudgetStops, journalFull, endPending>>

\* stopWith committing Stopping and the cancel forked in the same step.
Interrupt(by) ==
    /\ loop' = "stopping"
    /\ stopBy' = by
    /\ heldAtStop' = Held
    /\ interruptedTurn' = turn
    /\ cancel' = "sent"
    /\ cancelBy' = by
    /\ UNCHANGED cancelled

\* stop in turnLoop, called by stopTurn in HostThreads from ThreadTurns.stop. Inside
\* uninterruptibleMask, Stopping and the forked cancel are one step; only the wait is
\* interruptible.
YouStop(forks) ==
    /\ loop = "running"
    /\ glass = "none"
    /\ ~replyInFlight
    /\ ~interruptInFlight
    /\ forks \/ Mutant("StopInterruptible")
    /\ IF forks
       THEN /\ Interrupt("you")
            /\ handler' = "waiting"
            /\ glass' = "waiting"
       ELSE /\ loop' = "stopping"
            /\ stopBy' = "you"
            /\ heldAtStop' = Held
            /\ handler' = "none"
            /\ glass' = "gaveUp"
            /\ UNCHANGED <<interruptedTurn, cancel, cancelBy, cancelled>>
    /\ UNCHANGED <<turn, steerVars, interruptInFlight, reply, replyInFlight, budgetVars,
                   endPending>>

\* boundHostCall's deadline in ThreadTurns.stop, or the connection drops: Glass stops waiting,
\* and the host interrupts the handler.
GlassGivesUp ==
    /\ glass = "waiting"
    /\ glass' = "gaveUp"
    /\ interruptInFlight' = TRUE
    /\ UNCHANGED <<loop, stopBy, turn, steerVars, cancelVars, handler, reply, replyInFlight,
                   budgetVars, endPending>>

\* The interrupt lands on stop's restore(Fiber.join): handBack never runs.
HandlerInterrupted ==
    /\ interruptInFlight
    /\ interruptInFlight' = FALSE
    /\ handler' = "none"
    /\ UNCHANGED <<loop, stopBy, turn, steerVars, cancelVars, glass, reply, replyInFlight,
                   budgetVars, endPending>>

\* interruptAll in claudeAdapter: Claude Code cancels the priority prompts it hasn't read.
ClaudeCancels ==
    /\ cancel = "sent"
    /\ cancel' = "answered"
    /\ cancelled' = {s \in Steers : Current(s) /\ ~shown[s]
                                    /\ (~consumed[s] \/ Mutant("StopReturnsEverySteer"))}
    /\ UNCHANGED <<loop, stopBy, turn, steerVars, cancelBy, interruptedTurn, heldAtStop,
                   callVars, budgetVars, endPending>>

\* The cancel's receipt, then handBack in turnLoop: Drop the cancelled steers and return
\* those the Turn held just before. For your stop it runs in the caller after the join; for an
\* over-budget stop, in the forked fiber, completing handedBack.
StopReceipt ==
    /\ cancel = "answered"
    /\ cancel' = "none"
    /\ LET dropped == cancelled \cap Held
           returned == IF Mutant("HandBackFromStopTime") THEN cancelled \cap heldAtStop
                       ELSE dropped
           to == IF cancelBy = "overBudget" THEN "overBudget"
                 ELSE IF handler = "waiting" THEN "you"
                 ELSE IF Mutant("HandBackInFork") THEN "nobody"
                 ELSE "none"
       IN /\ handedBy' = [s \in Steers |->
                             IF s \in dropped /\ to # "none" THEN to ELSE handedBy[s]]
          /\ IF to = "you"
             THEN /\ reply' = returned
                  /\ replyInFlight' = TRUE
                  /\ handler' = "none"
             ELSE UNCHANGED <<reply, replyInFlight, handler>>
          /\ IF to = "overBudget"
             THEN /\ obHanded' = returned
                  /\ obDone' = TRUE
             ELSE UNCHANGED <<obHanded, obDone>>
    /\ UNCHANGED <<loop, stopBy, turn, inTurn, consumed, shown, requeued, over, cancelBy,
                   cancelled, interruptedTurn, heldAtStop, glass, interruptInFlight,
                   overBudgetStops, journalFull, fullSeen, endPending>>

\* StopTurn's reply: ThreadTurns.stop prepends what came back to the queue, unless it stopped
\* waiting.
GlassGetsReply ==
    /\ replyInFlight
    /\ replyInFlight' = FALSE
    /\ IF glass = "waiting"
       THEN /\ requeued' = [s \in Steers |-> requeued[s] \/ s \in reply]
            /\ glass' = "none"
       ELSE UNCHANGED <<requeued, glass>>
    /\ UNCHANGED <<loop, stopBy, turn, inTurn, consumed, shown, handedBy, over, cancelVars,
                   handler, interruptInFlight, reply, budgetVars, endPending>>

\* append and acknowledge in Journal.
JournalFills ==
    /\ ~journalFull
    /\ journalFull' = TRUE
    /\ UNCHANGED <<loop, stopBy, turn, steerVars, cancelVars, callVars, obHanded, obDone,
                   overBudgetStops, fullSeen, endPending>>

JournalDrains ==
    /\ journalFull
    /\ journalFull' = FALSE
    /\ UNCHANGED <<loop, stopBy, turn, steerVars, cancelVars, callVars, obHanded, obDone,
                   overBudgetStops, fullSeen, endPending>>

\* stopOverBudget in turnLoop, after settle saw a full report: only a Running Turn stops.
OverBudgetStop ==
    /\ fullSeen
    /\ fullSeen' = FALSE
    /\ IF loop = "running"
       THEN /\ Interrupt("overBudget")
            /\ overBudgetStops' = overBudgetStops + 1
            /\ obDone' = FALSE
       ELSE IF loop = "stopping" /\ Mutant("OverBudgetStopsWhileStopping")
       THEN /\ overBudgetStops' = overBudgetStops + 1
            /\ UNCHANGED <<loop, stopBy, cancelVars, obDone>>
       ELSE UNCHANGED <<loop, stopBy, cancelVars, overBudgetStops, obDone>>
    /\ UNCHANGED <<turn, steerVars, callVars, obHanded, journalFull, endPending>>

\* A result (onResult in claudeTurn) or Claude Code exiting (Exited, then the Exited phase):
\* the Turn shows every steer it still holds and ends.
AgentEndsTurn(exits) ==
    /\ HoldsTurn
    /\ LoopFree
    /\ LET hides == (loop = "stopping" /\ Mutant("EndHidesStopSteers"))
                    \/ (exits /\ Mutant("ExitHidesSteers"))
       IN shown' = [s \in Steers |-> shown[s] \/ (s \in Held /\ ~hides)]
    /\ loop' = IF exits THEN "exited" ELSE "idle"
    /\ endPending' = TRUE
    /\ UNCHANGED <<stopBy, turn, inTurn, consumed, requeued, handedBy, over, cancelVars, callVars,
                   budgetVars>>

\* settle reporting TurnEnded: after an over-budget stop it awaits handedBack and carries it as
\* steersNotTakenIn, which Transcripts queues again.
EndReported ==
    /\ endPending
    /\ stopBy = "overBudget" => obDone
    /\ endPending' = FALSE
    /\ requeued' = [s \in Steers |->
                       requeued[s]
                       \/ (stopBy = "overBudget" /\ s \in obHanded
                           /\ ~Mutant("EndDropsStopSteers"))]
    /\ over' = [s \in Steers |-> over[s] \/ (inTurn[s] = turn /\ turn > 0)]
    /\ UNCHANGED <<loop, stopBy, turn, inTurn, consumed, shown, handedBy, cancelVars, callVars,
                   budgetVars>>

Next ==
    \/ AgentStartsTurn
    \/ \E s \in Steers : YouSteer(s) \/ AgentReadsSteer(s) \/ AgentAnswersSteer(s)
    \/ AgentWrites
    \/ \E forks \in BOOLEAN : YouStop(forks)
    \/ GlassGivesUp
    \/ HandlerInterrupted
    \/ ClaudeCancels
    \/ StopReceipt
    \/ GlassGetsReply
    \/ JournalFills
    \/ JournalDrains
    \/ OverBudgetStop
    \/ \E exits \in BOOLEAN : AgentEndsTurn(exits)
    \/ EndReported

Spec == Init /\ [][Next]_vars

OneOverBudgetStopPerTurn == overBudgetStops <= 1

StoppingTurnIsInterrupted == loop = "stopping" => interruptedTurn = turn

NoSteerTwice == \A s \in Steers : requeued[s] => ~shown[s] /\ ~consumed[s]

ReturnedSteersComeBack ==
    \A s \in Steers : over[s] /\ handedBy[s] = "overBudget" => requeued[s]

NoSteerLost ==
    \A s \in Steers : over[s] /\ handedBy[s] \in {"none", "nobody"} => shown[s] \/ requeued[s]

StopReplyReachesGlass ==
    \A s \in Steers : handedBy[s] = "you" /\ ~replyInFlight => requeued[s]
==============================================================================
