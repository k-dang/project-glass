----------------------------- MODULE ScheduleTimes -----------------------------
EXTENDS Naturals, FiniteSets

CONSTANTS Interval, SkippedAfter, MaxTime, MaxRestarts, Broken

VARIABLES
    now,
    dueAfter,
    waiting,
    recorded,
    turn,
    restarts,
    lastTold,
    listedBefore

vars == <<now, dueAfter, waiting, recorded, turn, restarts, lastTold, listedBefore>>

Mutant(name) == name \in Broken

Max(s) == CHOOSE m \in s : \A x \in s : x <= m

Init ==
    /\ now = 0
    /\ dueAfter = 0
    /\ waiting = {}
    /\ recorded = {}
    /\ turn = "idle"
    /\ restarts = 0
    /\ lastTold = 0
    /\ listedBefore = {}

NextDue == dueAfter + Interval

LatestDue == dueAfter + ((now - dueAfter) \div Interval) * Interval

\* Time passes, and the clock may not look: the device sleeps or the next check is a minute off.
Tick ==
    /\ now < MaxTime
    /\ now' = now + 1
    /\ listedBefore' = {}
    /\ UNCHANGED <<dueAfter, waiting, recorded, turn, restarts, lastTold>>

\* ClockSource.report: a Schedule whose Due Event still waits to be told isn't checked. A time
\* noticed more than SkippedAfter late is skipped with moveDueAfter; one noticed sooner is recorded,
\* once per time, as a ScheduleDue Event.
Check ==
    /\ waiting = {} \/ Mutant("CheckWhileWaiting")
    /\ LatestDue > dueAfter
    /\ IF now - LatestDue > SkippedAfter
          THEN /\ dueAfter' = LatestDue
               /\ UNCHANGED <<waiting, recorded>>
          ELSE /\ LatestDue \notin recorded
               /\ waiting' = waiting \cup {LatestDue}
               /\ recorded' = recorded \cup {LatestDue}
               /\ UNCHANGED dueAfter
    /\ listedBefore' = {}
    /\ UNCHANGED <<now, turn, restarts, lastTold>>

\* sendUpdate when the subscriber is idle: pendingFor tells the Due Event, and deliver saves the
\* Schedule's new due_after with its cursor as the Update starts.
Tell ==
    /\ turn = "idle"
    /\ waiting # {}
    /\ turn' = "update"
    /\ waiting' = {}
    /\ dueAfter' = IF Mutant("CountOnFromDueAt") THEN Max(waiting) ELSE now
    /\ lastTold' = now
    /\ listedBefore' = {}
    /\ UNCHANGED <<now, recorded, restarts>>

TurnEnds ==
    /\ turn # "idle"
    /\ turn' = "idle"
    /\ listedBefore' = {}
    /\ UNCHANGED <<now, dueAfter, waiting, recorded, restarts, lastTold>>

\* Glass quits and starts again. due_after is a column, so it stays as it was.
GlassRestarts ==
    /\ restarts < MaxRestarts
    /\ restarts' = restarts + 1
    /\ turn' = "idle"
    /\ dueAfter' =
           CASE Mutant("CountFromStart") -> now
             [] Mutant("LookBackToLastDue") -> IF recorded = {} THEN 0 ELSE Max(recorded)
             [] OTHER -> dueAfter
    /\ listedBefore' = {NextDue}
    /\ UNCHANGED <<now, waiting, recorded, lastTold>>

Next == Tick \/ Check \/ Tell \/ TurnEnds \/ GlassRestarts

Spec == Init /\ [][Next]_vars

NextDueSurvivesRestart == \A listed \in listedBefore : NextDue = listed

OneDueWaits == Cardinality(waiting) <= 1

NoBacklog == \A due \in waiting : due > lastTold
==============================================================================
