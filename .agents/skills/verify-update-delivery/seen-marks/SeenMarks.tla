------------------------------- MODULE SeenMarks -------------------------------
EXTENDS Naturals

CONSTANTS MaxEvents, MaxOtherTurns, MaxRestarts, Broken

VARIABLES
    logged,
    waits,
    cursor,
    turn,
    carried,
    lastEnding,
    lastTold,
    otherTurns,
    restarts,
    heard,
    seen

vars == <<logged, waits, cursor, turn, carried, lastEnding, lastTold, otherTurns, restarts, heard,
          seen>>

ended == <<lastEnding, lastTold, heard>>

Mutant(name) == name \in Broken

Init ==
    /\ logged = 0
    /\ waits = {}
    /\ cursor = 0
    /\ turn = "idle"
    /\ carried = {}
    /\ lastEnding = "none"
    /\ lastTold = {}
    /\ otherTurns = 0
    /\ restarts = 0
    /\ heard = {}
    /\ seen = {}

Pending == {e \in 1..logged : e > cursor}

\* The glass Source records that work the subscriber started finished, failed, or waits on the user.
RecordEvent ==
    /\ logged < MaxEvents
    /\ logged' = logged + 1
    /\ \/ waits' = waits \cup {logged + 1}
       \/ UNCHANGED waits
    /\ UNCHANGED <<cursor, turn, carried, ended, otherTurns, restarts, seen>>

StartUpdate ==
    /\ turn = "idle"
    /\ Pending # {}
    /\ turn' = "update"
    /\ carried' = Pending
    /\ cursor' = logged
    /\ UNCHANGED <<logged, waits, ended, otherTurns, restarts, seen>>

\* Glass tells an Update its agent never got again, with what came since, and wakes a Lead whose
\* Update was cut off the same way.
TellAgain ==
    /\ turn = "idle"
    /\ lastEnding \in {"undelivered", "interrupted", "cutOff"}
    /\ turn' = "update"
    /\ carried' = lastTold \cup Pending
    /\ cursor' = logged
    /\ UNCHANGED <<logged, waits, ended, otherTurns, restarts, seen>>

StartOtherTurn ==
    /\ turn = "idle"
    /\ otherTurns < MaxOtherTurns
    /\ otherTurns' = otherTurns + 1
    /\ turn' = "other"
    /\ UNCHANGED <<logged, waits, cursor, carried, ended, restarts, seen>>

\* An Update that never reached the agent ends Failed, marked undelivered when the agent was busy
\* with a Turn of its own. One lost with Glass or its agent host ends
\* Interrupted or Cut off, and Glass can't tell what the agent took in, so it counts as not heard.
EndTurn(reached, missed) ==
    /\ turn # "idle"
    /\ turn' = "idle"
    /\ lastEnding' = IF turn # "update" THEN "other" ELSE IF reached THEN "reached" ELSE missed
    /\ lastTold' = IF turn = "update" THEN carried ELSE {}
    /\ heard' = IF turn = "update" /\ reached THEN heard \cup carried ELSE heard
    /\ UNCHANGED <<logged, waits, cursor, carried, otherTurns, seen>>

TurnEnds ==
    /\ \E reached \in BOOLEAN, missed \in {"failed", "undelivered"} : EndTurn(reached, missed)
    /\ UNCHANGED restarts

\* A restart without the agent host, or the host going away while Glass is open.
GlassRestarts ==
    /\ restarts < MaxRestarts
    /\ restarts' = restarts + 1
    /\ \E missed \in {"interrupted", "cutOff"} : EndTurn(FALSE, missed)

\* After any Turn ends, Glass reads the subscriber's last ended Turn and, when it is an Update that
\* reached the agent, marks the finished work it told seen.
MarkTold ==
    /\ \/ lastEnding = "reached"
       \/ Mutant("MarkFailedUpdate") /\ lastEnding \in {"failed", "undelivered"}
       \/ Mutant("MarkInterruptedUpdate") /\ lastEnding = "interrupted"
       \/ Mutant("MarkCutOffUpdate") /\ lastEnding = "cutOff"
       \/ Mutant("MarkRunningUpdate") /\ turn = "update"
    /\ LET told == IF Mutant("MarkRunningUpdate") /\ turn = "update" THEN carried ELSE lastTold
       IN seen' = seen \cup (IF Mutant("MarkWaiting") THEN told ELSE told \ waits)
    /\ UNCHANGED <<logged, waits, cursor, turn, carried, ended, otherTurns, restarts>>

Next ==
    \/ RecordEvent
    \/ StartUpdate
    \/ TellAgain
    \/ StartOtherTurn
    \/ TurnEnds
    \/ GlassRestarts
    \/ MarkTold

Spec == Init /\ [][Next]_vars

WaitingStaysUnseen == seen \cap waits = {}

SeenOnlyOnceHeard == seen \subseteq heard
==============================================================================
