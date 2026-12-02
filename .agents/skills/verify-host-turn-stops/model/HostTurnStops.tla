---------------------------- MODULE HostTurnStops ----------------------------
EXTENDS Naturals

CONSTANTS MaxTurns, MaxSteers, Broken

Steers == 1..MaxSteers

VARIABLES
    \* turnLoop's phase: "idle", "running", "stopping" or "exited".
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
    \* Per steer: the host took it but the Steer call's reply was lost. Only the
    \* LostSteerReplyQueues mutant falls back from it.
    steerFailed,
    \* Per steer: Glass sent it again as a new message after its Steer call failed.
    queuedAfterSteer,
    \* Per steer: which stop's hand-back dropped it from the Turn: "none", "you", or "overBudget".
    \* Either way the Turn's TurnEnded carries it as steersNotTakenIn.
    handedBy,
    \* Per steer: its Turn's end is reported.
    over,
    \* The Turn's steers when the stop committed Stopping. Only the HandBackFromStopTime
    \* mutant reads it.
    heldAtStop,
    \* The Turn the last stop interrupted Claude Code for.
    interruptedTurn,
    \* The forked cancel: "none", "sent" (interruptAll on its way), or "answered" (Claude Code
    \* cancelled `cancelled`, the receipt is on its way back).
    cancel,
    cancelled,
    \* stop's caller on the host: "waiting" for handedBack, or "none".
    handler,
    \* ThreadTurns.stop in Glass: "none", "waiting" for StopTurn's reply, or "gaveUp".
    glass,
    interruptInFlight,
    \* What StopTurn's reply carries. Only the StopRepliesWithSteers mutant puts Steers in it.
    reply,
    replyInFlight,
    \* What the stop's handBack returned, and whether handedBack holds it yet.
    handed,
    handedDone,
    journalFull,
    \* settle saw a report come back full and hasn't run stopOverBudget yet.
    fullSeen,
    \* AgentEndsTurn committed and settle hasn't reported TurnEnded yet.
    endPending,
    \* Per steer: the reported TurnEnded carries it in steersNotTakenIn.
    carriedInEnd,
    \* The reported TurnEnded is on its way to Glass.
    endInFlight,
    \* Glass saved an ending for the Turn.
    glassEnded,
    \* stepTurn's hostEnded: Glass saved the host's TurnEnded for the Turn.
    hostEnded,
    \* Glass saved the Turn's TurnEnded, so it may read it from the journal again.
    endSaved,
    \* Per steer: Glass queued it again a second time.
    queuedTwice

vars == <<loop, stopBy, turn, inTurn, consumed, shown, requeued, steerFailed, queuedAfterSteer,
          handedBy, over,
          heldAtStop, interruptedTurn, cancel, cancelled, handler, glass, interruptInFlight, reply,
          replyInFlight, handed, handedDone, journalFull, fullSeen, endPending, carriedInEnd,
          endInFlight, glassEnded, hostEnded, endSaved, queuedTwice>>

steerVars == <<inTurn, consumed, shown, requeued, steerFailed, queuedAfterSteer, handedBy, over>>
cancelVars == <<cancel, cancelled, interruptedTurn, heldAtStop>>
callVars == <<handler, glass, interruptInFlight, reply, replyInFlight>>
budgetVars == <<handed, handedDone, journalFull, fullSeen>>
endVars == <<endPending, carriedInEnd, endInFlight, glassEnded>>
savedVars == <<hostEnded, endSaved, queuedTwice>>

Mutant(name) == name \in Broken

Init ==
    /\ loop = "idle"
    /\ stopBy = "none"
    /\ turn = 0
    /\ inTurn = [s \in Steers |-> 0]
    /\ consumed = [s \in Steers |-> FALSE]
    /\ shown = [s \in Steers |-> FALSE]
    /\ requeued = [s \in Steers |-> FALSE]
    /\ steerFailed = [s \in Steers |-> FALSE]
    /\ queuedAfterSteer = [s \in Steers |-> FALSE]
    /\ handedBy = [s \in Steers |-> "none"]
    /\ over = [s \in Steers |-> FALSE]
    /\ heldAtStop = {}
    /\ interruptedTurn = 0
    /\ cancel = "none"
    /\ cancelled = {}
    /\ handler = "none"
    /\ glass = "none"
    /\ interruptInFlight = FALSE
    /\ reply = {}
    /\ replyInFlight = FALSE
    /\ handed = {}
    /\ handedDone = FALSE
    /\ journalFull = FALSE
    /\ fullSeen = FALSE
    /\ endPending = FALSE
    /\ carriedInEnd = [s \in Steers |-> FALSE]
    /\ endInFlight = FALSE
    /\ glassEnded = FALSE
    /\ hostEnded = FALSE
    /\ endSaved = FALSE
    /\ queuedTwice = [s \in Steers |-> FALSE]

Current(s) == inTurn[s] = turn /\ turn > 0 /\ ~over[s]

HoldsTurn == loop \in {"running", "stopping"}

\* heldSteersOf: the steers the Turn's state still holds.
Held == {s \in Steers : HoldsTurn /\ Current(s) /\ ~shown[s] /\ handedBy[s] = "none"}

\* The loop fiber runs one step at a time: settle finishes before the next input is taken.
LoopFree == ~fullSeen /\ ~endPending

\* begin in turnLoop, from startTurn. Glass starts no Turn while ThreadTurns.stop waits under
\* the Thread's lock, nor before it saved the last one's ending. Bound: the last stop's cancel
\* and its RPC messages are done first.
AgentStartsTurn ==
    /\ loop = "idle"
    /\ turn < MaxTurns
    /\ LoopFree
    /\ turn = 0 \/ glassEnded
    /\ ~endInFlight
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
    /\ handed' = {}
    /\ handedDone' = FALSE
    /\ glassEnded' = FALSE
    /\ hostEnded' = FALSE
    /\ endSaved' = FALSE
    /\ UNCHANGED <<steerVars, interruptedTurn, cancel, handler, interruptInFlight, reply,
                   replyInFlight, journalFull, fullSeen, endPending, carriedInEnd, endInFlight,
                   queuedTwice>>

\* trySteer in ThreadTurns calls Steer; steer in turnLoop (refused unless Running) commits it
\* and claudeAdapter offers it to Claude Code. The reply can be lost to a dropped connection;
\* trySteer then fails with a ThreadError rather than send the message again.
YouSteer(s, lost) ==
    /\ loop = "running"
    /\ inTurn[s] = 0
    /\ inTurn' = [inTurn EXCEPT ![s] = turn]
    /\ steerFailed' = [steerFailed EXCEPT ![s] = lost]
    /\ UNCHANGED <<loop, stopBy, turn, consumed, shown, requeued, queuedAfterSteer, handedBy, over,
                   cancelVars, callVars, budgetVars, endVars>>

\* The LostSteerReplyQueues mutant: trySteer returns false for a lost reply, so
\* ThreadTurns.steer sends the message again with startOrQueue.
SteerFallsBack(s) ==
    /\ Mutant("LostSteerReplyQueues")
    /\ steerFailed[s]
    /\ glass # "waiting"
    /\ steerFailed' = [steerFailed EXCEPT ![s] = FALSE]
    /\ queuedAfterSteer' = [queuedAfterSteer EXCEPT ![s] = TRUE]
    /\ UNCHANGED <<loop, stopBy, turn, inTurn, consumed, shown, requeued, handedBy, over,
                   cancelVars, callVars, budgetVars, endVars>>

\* Claude Code takes in a priority prompt it hasn't cancelled.
AgentReadsSteer(s) ==
    /\ HoldsTurn
    /\ Current(s)
    /\ ~consumed[s]
    /\ s \notin cancelled
    /\ consumed' = [consumed EXCEPT ![s] = TRUE]
    /\ UNCHANGED <<loop, stopBy, turn, inTurn, shown, requeued, steerFailed, queuedAfterSteer,
                   handedBy, over, cancelVars, callVars, budgetVars, endVars>>

\* takeIn and showSteers in claudeTurn: a reply stamped with a held steer's uuid.
AgentAnswersSteer(s) ==
    /\ LoopFree
    /\ s \in Held
    /\ consumed[s]
    /\ shown' = [shown EXCEPT ![s] = TRUE]
    /\ fullSeen' = journalFull
    /\ UNCHANGED <<loop, stopBy, turn, inTurn, consumed, requeued, steerFailed, queuedAfterSteer,
                   handedBy, over, cancelVars, callVars, handed, handedDone, journalFull, endVars>>

\* Any other output of a running Turn, reported to a full journal.
AgentWrites ==
    /\ HoldsTurn
    /\ LoopFree
    /\ journalFull
    /\ fullSeen' = TRUE
    /\ UNCHANGED <<loop, stopBy, turn, steerVars, cancelVars, callVars, handed, handedDone,
                   journalFull, endVars>>

\* stopWith committing Stopping and forking the cancel and its handBack, in one uninterruptible
\* step.
Interrupt(by) ==
    /\ loop' = "stopping"
    /\ stopBy' = by
    /\ heldAtStop' = Held
    /\ interruptedTurn' = turn
    /\ cancel' = "sent"
    /\ UNCHANGED cancelled

\* stop in turnLoop, called by stopTurn in HostThreads from ThreadTurns.stop. Stopping and the
\* forked cancel are one step; only the wait for handedBack is interruptible.
YouStop(forks) ==
    /\ loop = "running"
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
            /\ UNCHANGED <<interruptedTurn, cancel, cancelled>>
    /\ UNCHANGED <<turn, steerVars, interruptInFlight, reply, replyInFlight, budgetVars,
                   endVars>>

\* ThreadTurns.stop on a Turn the host has already ended: stop in turnLoop finds no Turn and
\* returns false, so notOnHost ends the Turn Stopped in Glass.
YouStopEndedTurn ==
    /\ turn > 0
    /\ ~HoldsTurn
    /\ ~glassEnded
    /\ glass # "waiting"
    /\ glassEnded' = TRUE
    /\ UNCHANGED <<loop, stopBy, turn, steerVars, cancelVars, callVars, budgetVars, endPending,
                   carriedInEnd, endInFlight>>

\* boundHostCall's deadline in ThreadTurns.stop, or the connection drops: Glass stops waiting,
\* the host interrupts the handler, and stopOn's false ends the Turn Stopped (notOnHost).
GlassGivesUp ==
    /\ glass = "waiting"
    /\ glass' = "gaveUp"
    /\ interruptInFlight' = TRUE
    /\ glassEnded' = TRUE
    /\ UNCHANGED <<loop, stopBy, turn, steerVars, cancelVars, handler, reply, replyInFlight,
                   budgetVars, endPending, carriedInEnd, endInFlight>>

\* The interrupt lands on stop's wait for handedBack; the forked handBack carries on.
HandlerInterrupted ==
    /\ interruptInFlight
    /\ interruptInFlight' = FALSE
    /\ handler' = "none"
    /\ UNCHANGED <<loop, stopBy, turn, steerVars, cancelVars, glass, reply, replyInFlight,
                   budgetVars, endVars>>

\* interruptAll in claudeAdapter: Claude Code cancels the priority prompts it hasn't read.
ClaudeCancels ==
    /\ cancel = "sent"
    /\ cancel' = "answered"
    /\ cancelled' = {s \in Steers : Current(s) /\ ~consumed[s]}
    /\ UNCHANGED <<loop, stopBy, turn, steerVars, interruptedTurn, heldAtStop, callVars,
                   budgetVars, endVars>>

\* The cancel's receipt, then handBack in the forked fiber: Drop the cancelled steers and
\* return those the Turn held just before.
StopReceipt ==
    /\ cancel = "answered"
    /\ cancel' = "none"
    /\ LET dropped == IF Mutant("StopReturnsEverySteer") THEN Held ELSE cancelled \cap Held
           returned == IF Mutant("HandBackFromStopTime") THEN cancelled \cap heldAtStop
                       ELSE dropped
       IN /\ handedBy' = [s \in Steers |-> IF s \in dropped THEN stopBy ELSE handedBy[s]]
          /\ handed' = returned
    /\ UNCHANGED <<loop, stopBy, turn, inTurn, consumed, shown, requeued, steerFailed,
                   queuedAfterSteer, over, cancelled, interruptedTurn, heldAtStop, callVars,
                   handedDone, journalFull, fullSeen, endVars>>

\* The forked fiber's onExit: Deferred.done(handedBack). Your stop's caller, if still waiting,
\* then answers StopTurn with true. The StopRepliesWithSteers mutant answers with your stop's
\* Steers instead of leaving them to the TurnEnded.
HandedBackCompletes ==
    /\ stopBy # "none"
    /\ cancel = "none"
    /\ ~handedDone
    /\ handedDone' = TRUE
    /\ IF handler = "waiting"
       THEN /\ handler' = "none"
            /\ replyInFlight' = TRUE
            /\ reply' = IF Mutant("StopRepliesWithSteers") THEN handed ELSE {}
       ELSE UNCHANGED <<handler, replyInFlight, reply>>
    /\ UNCHANGED <<loop, stopBy, turn, steerVars, cancelVars, glass, interruptInFlight, handed,
                   journalFull, fullSeen, endVars>>

\* StopTurn's reply: ThreadTurns.stop is done, unless it stopped waiting.
GlassGetsReply ==
    /\ replyInFlight
    /\ replyInFlight' = FALSE
    /\ IF glass = "waiting"
       THEN /\ requeued' = [s \in Steers |-> requeued[s] \/ s \in reply]
            /\ glass' = "none"
       ELSE UNCHANGED <<requeued, glass>>
    /\ UNCHANGED <<loop, stopBy, turn, inTurn, consumed, shown, steerFailed, queuedAfterSteer,
                   handedBy, over, cancelVars, handler, interruptInFlight, reply, budgetVars,
                   endVars>>

\* append and acknowledge in Journal.
JournalFills ==
    /\ ~journalFull
    /\ journalFull' = TRUE
    /\ UNCHANGED <<loop, stopBy, turn, steerVars, cancelVars, callVars, handed, handedDone,
                   fullSeen, endVars>>

JournalDrains ==
    /\ journalFull
    /\ journalFull' = FALSE
    /\ UNCHANGED <<loop, stopBy, turn, steerVars, cancelVars, callVars, handed, handedDone,
                   fullSeen, endVars>>

\* stopOverBudget in turnLoop, after settle saw a full report: only a Running Turn stops.
OverBudgetStop ==
    /\ fullSeen
    /\ fullSeen' = FALSE
    /\ IF loop = "running"
       THEN Interrupt("overBudget")
       ELSE UNCHANGED <<loop, stopBy, cancelVars>>
    /\ UNCHANGED <<turn, steerVars, callVars, handed, handedDone, journalFull, endVars>>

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
    /\ UNCHANGED <<stopBy, turn, inTurn, consumed, requeued, steerFailed, queuedAfterSteer,
                   handedBy, over, cancelVars, callVars, budgetVars, carriedInEnd, endInFlight,
                   glassEnded>>

\* settle reporting TurnEnded: after either stop it awaits handedBack and carries it as
\* steersNotTakenIn.
EndReported ==
    /\ endPending
    /\ (stopBy # "none" /\ ~Mutant("EndSkipsHandBackWait")) => handedDone
    /\ endPending' = FALSE
    /\ carriedInEnd' = [s \in Steers |->
                           carriedInEnd[s]
                           \/ (stopBy # "none" /\ handedDone /\ s \in handed
                               /\ ~Mutant("EndDropsStopSteers")
                               /\ ~(stopBy = "you" /\ Mutant("StopRepliesWithSteers")))]
    /\ endInFlight' = TRUE
    /\ over' = [s \in Steers |-> over[s] \/ (inTurn[s] = turn /\ turn > 0)]
    /\ UNCHANGED <<loop, stopBy, turn, inTurn, consumed, shown, requeued, steerFailed,
                   queuedAfterSteer, handedBy, cancelVars, callVars, budgetVars, glassEnded>>

\* Glass saves the TurnEnded (save and writeEnded in Transcripts, stepTurn) and queues its
\* steersNotTakenIn again. A Turn still running in Glass takes the host's ending and sets
\* hostEnded. A Turn Glass already ended keeps its ending, and stepEnded hands the Steers back
\* only while hostEnded is unset (handBackSteers), then sets it. The LateEndDropsSteers mutant
\* drops them for a Turn Glass already ended, HostEndUnmarked leaves hostEnded unset when the
\* Turn takes the host's ending, and HostEndsHandBackAgain ignores hostEnded.
SaveEnd ==
    LET handsBack == \/ ~glassEnded
                     \/ /\ ~hostEnded \/ Mutant("HostEndsHandBackAgain")
                        /\ ~Mutant("LateEndDropsSteers")
        back == {s \in Steers : carriedInEnd[s] /\ inTurn[s] = turn}
    IN /\ IF handsBack
          THEN /\ requeued' = [s \in Steers |-> requeued[s] \/ s \in back]
               /\ queuedTwice' = [s \in Steers |-> queuedTwice[s] \/ (requeued[s] /\ s \in back)]
          ELSE UNCHANGED <<requeued, queuedTwice>>
       /\ hostEnded' = (hostEnded \/ glassEnded \/ ~Mutant("HostEndUnmarked"))
       /\ glassEnded' = TRUE
       /\ endSaved' = TRUE

GlassAppliesEnd ==
    /\ endInFlight
    /\ endInFlight' = FALSE
    /\ SaveEnd
    /\ UNCHANGED <<loop, stopBy, turn, inTurn, consumed, shown, steerFailed, queuedAfterSteer,
                   handedBy, over, cancelVars, callVars, budgetVars, endPending, carriedInEnd>>

\* Glass reads the Turn's TurnEnded from the journal again and saves it again.
GlassAppliesEndAgain ==
    /\ endSaved
    /\ ~endInFlight
    /\ SaveEnd
    /\ UNCHANGED <<loop, stopBy, turn, inTurn, consumed, shown, steerFailed, queuedAfterSteer,
                   handedBy, over, cancelVars, callVars, budgetVars, endPending, carriedInEnd,
                   endInFlight>>

Next ==
    \/ AgentStartsTurn
    \/ /\ \/ \E s \in Steers, lost \in BOOLEAN : YouSteer(s, lost)
          \/ \E s \in Steers : AgentReadsSteer(s) \/ AgentAnswersSteer(s) \/ SteerFallsBack(s)
          \/ AgentWrites
          \/ \E forks \in BOOLEAN : YouStop(forks)
          \/ YouStopEndedTurn
          \/ GlassGivesUp
          \/ HandlerInterrupted
          \/ ClaudeCancels
          \/ StopReceipt
          \/ HandedBackCompletes
          \/ GlassGetsReply
          \/ JournalFills
          \/ JournalDrains
          \/ OverBudgetStop
          \/ \E exits \in BOOLEAN : AgentEndsTurn(exits)
          \/ EndReported
       /\ UNCHANGED savedVars
    \/ GlassAppliesEnd
    \/ GlassAppliesEndAgain

Spec == Init /\ [][Next]_vars

StoppingTurnIsInterrupted == loop = "stopping" => interruptedTurn = turn

NoSteerTwice == \A s \in Steers : requeued[s] => ~shown[s] /\ ~consumed[s]

ReturnedSteersComeBack ==
    \A s \in Steers : over[s] /\ handedBy[s] = "overBudget" => carriedInEnd[s]

NoSteerLost ==
    \A s \in Steers : over[s] /\ handedBy[s] = "none" => shown[s]

StopReplyReachesGlass ==
    \A s \in Steers : over[s] /\ handedBy[s] = "you" /\ ~endInFlight => requeued[s]

EndedSteersReachQueue ==
    \A s \in Steers : carriedInEnd[s] /\ ~endInFlight => requeued[s]

SteerQueuedOnce == \A s \in Steers : ~queuedTwice[s]

SteerQueuedOnlyIfNotTaken ==
    \A s \in Steers : queuedAfterSteer[s] => ~consumed[s] /\ ~shown[s]
==============================================================================
