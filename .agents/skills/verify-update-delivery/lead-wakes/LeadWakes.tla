------------------------------- MODULE LeadWakes -------------------------------
EXTENDS Naturals, Sequences

CONSTANTS MaxTurns, MaxEvents, MaxRestarts, WakesAtMost, Broken

VARIABLES
    turns,
    logged,
    cursor,
    queued,
    restarts,
    restartedAt,
    neededNoWake,
    streak

vars == <<turns, logged, cursor, queued, restarts, restartedAt, neededNoWake, streak>>

Mutant(name) == name \in Broken

Init ==
    /\ turns = <<>>
    /\ logged = 0
    /\ cursor = 0
    /\ queued = FALSE
    /\ restarts = 0
    /\ restartedAt = 0
    /\ neededNoWake = FALSE
    /\ streak = 0

Last == Len(turns)

Idle == IF Last = 0 THEN TRUE ELSE turns[Last].end # "running"

Indexes == 1..Last

LastBy(by) ==
    IF \E i \in Indexes : turns[i].by = by
    THEN CHOOSE i \in Indexes :
             turns[i].by = by /\ \A j \in Indexes : turns[j].by = by => j <= i
    ELSE 0

LastUpdate == LastBy("update")

\* glassWentAway in apps/server/src/cutOffTurns.ts: Cut off or Interrupted.
WasLost(i) ==
    \/ turns[i].end = "lost"
    \/ turns[i].end = "stopped" /\ Mutant("StopCountsAsLost")

\* lostWork in cutOffTurns.ts, over the Turns lostWorkOf in Transcripts.ts reads: from the last
\* Update, and only since the user's last message for what isn't news.
News ==
    IF LastUpdate # 0 /\ WasLost(LastUpdate) /\ ~Mutant("ForgetNews")
    THEN turns[LastUpdate].events ELSE {}

LostTurns ==
    LET from == IF LastBy("user") > LastUpdate THEN LastBy("user") ELSE LastUpdate
        first == IF Mutant("HeardUpdateStaysLost") \/ from = 0 THEN 1 ELSE from
    IN {i \in first..Last : WasLost(i)}

Messages ==
    UNION {IF turns[i].by # "update" THEN {i}
           ELSE IF Mutant("ForgetMessages") THEN {} ELSE turns[i].messages : i \in LostTurns}

Owed == LostTurns # {} \/ News # {}

InARow ==
    IF /\ Last # 0
       /\ WasLost(Last)
       /\ turns[Last].by = "update"
       /\ ~(Mutant("RestartForgetsCount") /\ Last <= restartedAt)
    THEN turns[Last].inARow + 1
    ELSE 1

Wakes == Owed /\ (InARow <= WakesAtMost \/ Mutant("NeverGiveUp"))

Pending == {e \in 1..logged : e > cursor}

\* whenIdle in apps/server/src/ThreadTurns.ts and startIfIdle in threadState.ts.
MayUpdate == Idle /\ (~queued \/ (Wakes /\ ~Mutant("WakeWaitsForQueued")))

Turn(by, events, messages, inARow) ==
    [by |-> by, end |-> "running", events |-> events, messages |-> messages, inARow |-> inARow]

Start(turn) == turns' = Append(turns, turn)

CanStart == Last < MaxTurns

RecordEvent ==
    /\ logged < MaxEvents
    /\ logged' = logged + 1
    /\ UNCHANGED <<turns, cursor, queued, restarts, restartedAt, neededNoWake, streak>>

\* A lost Turn no Update has told the Lead of since, which is all that may wake it.
Untold == \E i \in Indexes :
    /\ turns[i].end = "lost"
    /\ \A j \in Indexes : j > i /\ turns[j].by = "update" => turns[j].end = "lost"

\* sendUpdate in apps/server/src/Updates.ts: one transaction starts the Turn and moves the cursor.
\* Waiting for one of the three places is this action not happening yet.
StartUpdate ==
    /\ CanStart
    /\ MayUpdate
    /\ Pending # {} \/ Wakes
    /\ Start(Turn("update", News \cup Pending, Messages, IF Owed THEN InARow ELSE 0))
    /\ cursor' = logged
    /\ neededNoWake' = (neededNoWake \/ (Pending = {} /\ ~Untold))
    /\ streak' = IF Pending = {} THEN streak + 1 ELSE 0
    /\ UNCHANGED <<logged, queued, restarts, restartedAt>>

MessageSent(by) ==
    /\ IF Idle
       THEN CanStart /\ Start(Turn(by, {}, {}, 0)) /\ streak' = 0 /\ UNCHANGED queued
       ELSE by = "user" /\ ~queued /\ queued' = TRUE /\ UNCHANGED <<turns, streak>>
    /\ UNCHANGED <<logged, cursor, restarts, restartedAt, neededNoWake>>

SendQueued ==
    /\ Idle
    /\ queued
    /\ CanStart
    /\ Start(Turn("user", {}, {}, 0))
    /\ queued' = FALSE
    /\ streak' = 0
    /\ UNCHANGED <<logged, cursor, restarts, restartedAt, neededNoWake>>

Ended(end) == [turns EXCEPT ![Last].end = end]

\* stepThread in threadState.ts: only Done and Failed start the next Queued message.
TurnFinishes ==
    /\ ~Idle
    /\ queued => CanStart
    /\ turns' = IF queued THEN Append(Ended("finished"), Turn("user", {}, {}, 0))
                ELSE Ended("finished")
    /\ queued' = FALSE
    /\ streak' = 0
    /\ UNCHANGED <<logged, cursor, restarts, restartedAt, neededNoWake>>

YouStop ==
    /\ ~Idle
    /\ turns' = Ended("stopped")
    /\ streak' = 0
    /\ UNCHANGED <<logged, cursor, queued, restarts, restartedAt, neededNoWake>>

HostGoesAway ==
    /\ ~Idle
    /\ turns' = Ended("lost")
    /\ UNCHANGED <<logged, cursor, queued, restarts, restartedAt, neededNoWake, streak>>

\* A kept agent host goes on with its Turn; otherwise the Turn ends Cut off or Interrupted.
GlassRestarts ==
    /\ restarts < MaxRestarts
    /\ restarts' = restarts + 1
    /\ restartedAt' = Last
    /\ \/ UNCHANGED turns
       \/ ~Idle /\ turns' = Ended("lost")
    /\ UNCHANGED <<logged, cursor, queued, neededNoWake, streak>>

Next ==
    \/ RecordEvent
    \/ StartUpdate
    \/ MessageSent("user")
    \/ MessageSent("agent")
    \/ SendQueued
    \/ TurnFinishes
    \/ YouStop
    \/ HostGoesAway
    \/ GlassRestarts

Spec == Init /\ [][Next]_vars

WokenOncePerLoss == ~neededNoWake

GivesUpWaking == streak <= WakesAtMost

NewsComesBack ==
    \A e \in 1..cursor :
        \/ e \in News
        \/ \E i \in Indexes :
               turns[i].by = "update" /\ turns[i].end # "lost" /\ e \in turns[i].events

MessageComesBack ==
    \A i \in Indexes :
        turns[i].end = "lost" /\ turns[i].by # "update" =>
            \/ i \in Messages
            \/ \E j \in Indexes :
                   /\ j > i
                   /\ \/ turns[j].by = "user"
                      \/ turns[j].by = "update" /\ turns[j].end # "lost" /\ i \in turns[j].messages

QueuedNeverStuck ==
    queued /\ Idle /\ Last # 0 /\ turns[Last].end = "lost" /\ InARow <= WakesAtMost => MayUpdate
==============================================================================
