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
    saidNothing,
    streak

vars == <<turns, logged, cursor, queued, restarts, restartedAt, neededNoWake, saidNothing, streak>>

Mutant(name) == name \in Broken

Init ==
    /\ turns = <<>>
    /\ logged = 0
    /\ cursor = 0
    /\ queued = FALSE
    /\ restarts = 0
    /\ restartedAt = 0
    /\ neededNoWake = FALSE
    /\ saidNothing = FALSE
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

\* The user's last message that their busy agent didn't refuse.
LastFromUser ==
    LET theirs == {i \in Indexes : turns[i].by = "user" /\ turns[i].end # "undelivered"}
    IN IF theirs = {} THEN 0 ELSE CHOOSE i \in theirs : \A j \in theirs : j <= i

\* glassWentAway in apps/server/src/cutOffTurns.ts: Cut off or Interrupted.
WasLost(i) ==
    \/ turns[i].end = "lost"
    \/ turns[i].end = "stopped" /\ Mutant("StopCountsAsLost")

\* The last Update, when its busy agent never got it.
Undelivered ==
    /\ LastUpdate # 0
    /\ turns[LastUpdate].end = "undelivered"
    /\ ~Mutant("ForgetUndelivered")

\* owedWork in cutOffTurns.ts, over the Turns owedWorkOf in Transcripts.ts reads: from the last
\* Update, and only since the user's last message for what isn't news.
News ==
    IF LastUpdate # 0 /\ (WasLost(LastUpdate) \/ Undelivered) /\ ~Mutant("ForgetNews")
    THEN turns[LastUpdate].events ELSE {}

LostTurns ==
    LET from == IF LastFromUser > LastUpdate THEN LastFromUser ELSE LastUpdate
        first == IF Mutant("HeardUpdateStaysLost") \/ from = 0 THEN 1 ELSE from
    IN {i \in first..Last : WasLost(i)}

GivenBack ==
    LostTurns \cup (IF Undelivered /\ LastFromUser <= LastUpdate THEN {LastUpdate} ELSE {})

Messages ==
    UNION {IF turns[i].by = "own" THEN {}
           ELSE IF turns[i].by # "update" THEN {i}
           ELSE IF Mutant("ForgetMessages") THEN {} ELSE turns[i].messages : i \in GivenBack}

HasSomethingToSay == News # {} \/ GivenBack # {} \/ Mutant("WakeWithNothing")

Owed ==
    /\ LostTurns # {} \/ (LastUpdate # 0 /\ WasLost(LastUpdate))
    /\ HasSomethingToSay

InARow ==
    IF /\ Last # 0
       /\ WasLost(Last)
       /\ turns[Last].by = "update"
       /\ ~(Mutant("RestartForgetsCount") /\ Last <= restartedAt)
    THEN turns[Last].inARow + 1
    ELSE IF ~Owed /\ Undelivered THEN turns[LastUpdate].inARow
    ELSE 1

Wakes == Owed /\ (InARow <= WakesAtMost \/ Mutant("NeverGiveUp"))

\* A Turn the agent turned away doesn't show that it is free.
SendsAgain ==
    /\ Undelivered
    /\ HasSomethingToSay
    /\ \E i \in LastUpdate + 1..Last : turns[i].end # "undelivered"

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
    /\ UNCHANGED <<turns, cursor, queued, restarts, restartedAt, neededNoWake, streak, saidNothing>>

\* A lost Turn no Update has told the Lead of since, which is all that may wake it.
Untold == \E i \in Indexes :
    /\ turns[i].end = "lost"
    /\ \A j \in Indexes : j > i /\ turns[j].by = "update" => turns[j].end = "lost"

\* sendUpdate in apps/server/src/Updates.ts: one transaction starts the Turn and moves the cursor.
\* Waiting for one of the three places is this action not happening yet.
\* Sending an undelivered Update again isn't a wake.
StartUpdate ==
    /\ CanStart
    /\ MayUpdate
    /\ Pending # {} \/ Wakes \/ SendsAgain
    /\ Start(Turn("update", News \cup Pending, Messages, IF Owed \/ Undelivered THEN InARow ELSE 0))
    /\ cursor' = logged
    /\ neededNoWake' = (neededNoWake \/ (Pending = {} /\ ~Untold /\ ~SendsAgain))
    /\ saidNothing' = (saidNothing \/ (Pending = {} /\ News = {} /\ GivenBack = {}))
    /\ streak' = IF Pending # {} THEN 0 ELSE IF Wakes THEN streak + 1 ELSE streak
    /\ UNCHANGED <<logged, queued, restarts, restartedAt>>

MessageSent(by) ==
    /\ IF Idle
       THEN CanStart /\ Start(Turn(by, {}, {}, 0)) /\ streak' = 0 /\ UNCHANGED queued
       ELSE by = "user" /\ ~queued /\ queued' = TRUE /\ UNCHANGED <<turns, streak>>
    /\ UNCHANGED <<logged, cursor, restarts, restartedAt, neededNoWake, saidNothing>>

SendQueued ==
    /\ Idle
    /\ queued
    /\ CanStart
    /\ Start(Turn("user", {}, {}, 0))
    /\ queued' = FALSE
    /\ streak' = 0
    /\ UNCHANGED <<logged, cursor, restarts, restartedAt, neededNoWake, saidNothing>>

Ended(end) == [turns EXCEPT ![Last].end = end]

\* stepThread in threadState.ts: a Turn that ends Done starts the next Queued message.
TurnFinishes ==
    /\ ~Idle
    /\ queued => CanStart
    /\ turns' = IF queued THEN Append(Ended("finished"), Turn("user", {}, {}, 0))
                ELSE Ended("finished")
    /\ queued' = FALSE
    /\ streak' = 0
    /\ UNCHANGED <<logged, cursor, restarts, restartedAt, neededNoWake, saidNothing>>

\* A failed Turn leaves the Queued message waiting. A Turn that fails after the Lead moved to another
\* Agent harness starts it, as TurnFinishes does.
TurnFails ==
    /\ ~Idle
    /\ queued
    /\ turns' = Ended("finished")
    /\ streak' = 0
    /\ UNCHANGED <<logged, cursor, queued, restarts, restartedAt, neededNoWake, saidNothing>>

\* The agent is busy with a Turn of its own, so the running one ends Failed, and the Queued message
\* waits as after any failure.
AgentTurnsAway ==
    /\ ~Idle
    /\ turns' = Ended("undelivered")
    /\ UNCHANGED <<logged, cursor, queued, restarts, restartedAt, neededNoWake, streak, saidNothing>>

\* The Turn the agent started by itself, once Glass saves it.
AgentStartsTurn ==
    /\ Idle
    /\ Last # 0
    /\ turns[Last].end = "undelivered"
    /\ CanStart
    /\ Start(Turn("own", {}, {}, 0))
    /\ streak' = 0
    /\ UNCHANGED <<logged, cursor, queued, restarts, restartedAt, neededNoWake, saidNothing>>

YouStop ==
    /\ ~Idle
    /\ turns' = Ended("stopped")
    /\ streak' = 0
    /\ UNCHANGED <<logged, cursor, queued, restarts, restartedAt, neededNoWake, saidNothing>>

HostGoesAway ==
    /\ ~Idle
    /\ turns' = Ended("lost")
    /\ UNCHANGED <<logged, cursor, queued, restarts, restartedAt, neededNoWake, streak, saidNothing>>

\* A kept agent host goes on with its Turn; otherwise the Turn ends Cut off or Interrupted.
GlassRestarts ==
    /\ restarts < MaxRestarts
    /\ restarts' = restarts + 1
    /\ restartedAt' = Last
    /\ \/ UNCHANGED turns
       \/ ~Idle /\ turns' = Ended("lost")
    /\ UNCHANGED <<logged, cursor, queued, neededNoWake, streak, saidNothing>>

Next ==
    \/ RecordEvent
    \/ StartUpdate
    \/ MessageSent("user")
    \/ MessageSent("agent")
    \/ SendQueued
    \/ TurnFinishes
    \/ TurnFails
    \/ AgentTurnsAway
    \/ AgentStartsTurn
    \/ YouStop
    \/ HostGoesAway
    \/ GlassRestarts

Spec == Init /\ [][Next]_vars

WokenOncePerLoss == ~neededNoWake

GivesUpWaking == streak <= WakesAtMost

Missed(i) == turns[i].end \in {"lost", "undelivered"}

WakesSaySomething == ~saidNothing

NewsComesBack ==
    \A e \in 1..cursor :
        \/ e \in News
        \/ \E i \in Indexes :
               turns[i].by = "update" /\ ~Missed(i) /\ e \in turns[i].events

MessageComesBack ==
    \A i \in Indexes :
        turns[i].end = "lost" /\ turns[i].by \notin {"update", "own"} =>
            \/ i \in Messages
            \/ \E j \in Indexes :
                   /\ j > i
                   /\ \/ turns[j].by = "user" /\ turns[j].end # "undelivered"
                      \/ turns[j].by = "update" /\ ~Missed(j) /\ i \in turns[j].messages

QueuedNeverStuck ==
    queued /\ Idle /\ Last # 0 /\ turns[Last].end = "lost" /\ InARow <= WakesAtMost => MayUpdate
==============================================================================
