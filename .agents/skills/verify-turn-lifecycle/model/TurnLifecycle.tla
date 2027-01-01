---------------------------- MODULE TurnLifecycle ----------------------------
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS MaxTurns, MaxQueued, MaxJournal, Broken

Turns == 1..MaxTurns
\* The Turn the agent starts by itself takes the last place, unless Glass started a Turn there.
Own == MaxTurns
NoTurn == 0
\* Undelivered is Failed with the undelivered mark.
Endings == {"Done", "Failed", "Undelivered", "Stopped", "CutOff", "Interrupted"}
Final == Endings \ {"CutOff"}
HostEndings == {"Done", "Failed", "Stopped"}
Running == {"sent", "delivered", "stopping"}

VARIABLES
    phase,
    delivering,
    handing,
    replying,
    hostTurn,
    journal,
    connected,
    queued,
    started,
    partOnFailed,
    interruptedHanded,
    unmarked

vars == <<phase, delivering, handing, replying,
          hostTurn, journal, connected, queued, started, partOnFailed, interruptedHanded,
          unmarked>>

calls == <<delivering, handing, replying>>

Mutant(name) == name \in Broken

Unfinished == {t \in Turns : phase[t] \in Running}

Ev(type) == [type |-> type, ending |-> "none"]
HostEnded(e) == [type |-> "hostEnded", ending |-> e]

NotReached == IF Mutant("TurnedAwayLooksFailed") THEN "Failed" ELSE "Undelivered"

\* stepTurn in apps/server/src/turnState.ts.
Step(p, ev) ==
    IF p \in Endings
    THEN IF ev.type = "hostEnded" /\ (p = "CutOff" \/ Mutant("FinalEndingsOverwritable"))
         THEN ev.ending ELSE p
    ELSE IF p = "stopping"
    THEN CASE ev.type \in {"refused", "busy", "displaced", "deliveryLost", "notOnHost"} -> "Stopped"
           [] ev.type = "hostEnded" ->
                IF ev.ending = "Stopped" /\ Mutant("StoppedEndIgnored") THEN p ELSE ev.ending
           [] OTHER -> p
    ELSE IF p = "sent"
    THEN CASE ev.type = "handOver" -> "delivered"
           [] ev.type = "displaced" -> NotReached
           [] ev.type = "refused" -> "Failed"
           [] ev.type = "stop" -> "Stopped"
           [] ev.type = "glassRestarted" ->
                IF Mutant("RestartKeepsSentTurns") THEN p ELSE "Interrupted"
           [] ev.type = "hostEnded" -> ev.ending
           [] OTHER -> p
    ELSE CASE ev.type \in {"busy", "displaced"} -> NotReached
           [] ev.type = "refused" -> "Failed"
           [] ev.type \in {"deliveryLost", "notOnHost"} -> "CutOff"
           [] ev.type = "stop" -> "stopping"
           [] ev.type = "glassRestarted" ->
                IF Mutant("RestartInterruptsHandedTurns") THEN "Interrupted" ELSE p
           [] ev.type = "hostEnded" -> ev.ending
           [] OTHER -> p

TakesParts(p) == p \notin {"Failed", "Undelivered"}

Init ==
    /\ phase = [t \in Turns |-> "unstarted"]
    /\ delivering = {}
    /\ handing = {}
    /\ replying = {}
    /\ hostTurn = NoTurn
    /\ journal = <<>>
    /\ connected = TRUE
    /\ queued = 0
    /\ started = 0
    /\ partOnFailed = FALSE
    /\ interruptedHanded = FALSE
    /\ unmarked = FALSE

OwnTurnBegan ==
    /\ started < Own
    /\ \/ hostTurn = Own
       \/ phase[Own] # "unstarted"
       \/ \E i \in 1..Len(journal) : journal[i].turn = Own

CanStart == started < MaxTurns /\ (started + 1 = Own => ~OwnTurnBegan)

\* insertTurn in apps/server/src/Transcripts.ts: a Turn Glass starts is sent.
StartTurn ==
    LET t == started + 1 IN
    /\ phase' = [phase EXCEPT ![t] = "sent"]
    /\ delivering' = delivering \cup {t}
    /\ started' = t

\* startsNext in apps/server/src/threadState.ts. switched: the Thread moved to another Agent harness
\* since the Turn started, which can happen to any Turn.
StartsNext(ending, switched) ==
    ending = "Done" \/ (ending \in {"Failed", "Undelivered"} /\ switched)

\* settle in Transcripts.ts: a Turn that ends Done starts the head Queued message, and so does one
\* that fails on a harness the Thread left, unless you were stopping it.
Settle(after, pending) ==
    \E switched \in BOOLEAN :
    IF /\ \E t \in Turns : phase[t] \notin Endings \cup {"stopping"}
                         /\ StartsNext(after[t], switched)
       /\ \A u \in Turns : after[u] \notin Running
       /\ queued > 0
       /\ CanStart
    THEN /\ phase' = [after EXCEPT ![started + 1] = "sent"]
         /\ delivering' = pending \cup {started + 1}
         /\ started' = started + 1
         /\ queued' = queued - 1
    ELSE /\ phase' = after
         /\ delivering' = pending
         /\ UNCHANGED <<started, queued>>

Apply(t, ev) == [phase EXCEPT ![t] = Step(phase[t], ev)]

\* A Turn the agent never got ends without the mark that says so.
LooksFailed(t) == phase[t] \in Running /\ phase'[t] = "Failed"

\* settleUndelivered in ThreadTurns.ts.
Refuse(t, pending, ev) == Settle(Apply(t, ev), pending)

\* send and sendQueued in apps/server/src/threadState.ts.
YouSend ==
    IF Unfinished = {} \/ Mutant("SendIgnoresRunningTurn")
    THEN /\ CanStart
         /\ StartTurn
         /\ UNCHANGED <<handing, replying, hostTurn, journal,
                        connected, queued, partOnFailed, interruptedHanded, unmarked>>
    ELSE /\ queued < MaxQueued
         /\ queued' = queued + 1
         /\ UNCHANGED <<phase, calls, hostTurn, journal,
                        connected, started, partOnFailed, interruptedHanded, unmarked>>

YouSendQueued ==
    /\ Unfinished = {}
    /\ queued > 0
    /\ CanStart
    /\ StartTurn
    /\ queued' = queued - 1
    /\ UNCHANGED <<handing, replying, hostTurn, journal, connected,
                   partOnFailed, interruptedHanded, unmarked>>

\* deliver in apps/server/src/ThreadTurns.ts: preparing the host fails before the hand-over.
PrepareFails(t) ==
    /\ t \in delivering
    /\ Refuse(t, delivering \ {t}, Ev("refused"))
    /\ UNCHANGED <<handing, replying, hostTurn, journal, connected,
                   partOnFailed, interruptedHanded, unmarked>>

\* dispatch in ThreadTurns.ts: handOver is saved before StartTurn is called.
HandOver(t) ==
    /\ t \in delivering
    /\ delivering' = delivering \ {t}
    /\ IF phase[t] = "sent"
       THEN /\ phase' = Apply(t, Ev("handOver"))
            /\ handing' = handing \cup {t}
       ELSE UNCHANGED <<phase, handing>>
    /\ UNCHANGED <<replying, hostTurn, journal, connected,
                   queued, started, partOnFailed, interruptedHanded, unmarked>>

\* startTurn in apps/server/src/agentHost/HostThreads.ts takes the Turn.
HostAccepts(t) ==
    /\ t \in handing
    /\ connected
    /\ hostTurn = NoTurn
    /\ hostTurn' = t
    /\ handing' = handing \ {t}
    /\ replying' = replying \cup {t}
    /\ UNCHANGED <<phase, delivering, journal,
                   connected, queued, started, partOnFailed, interruptedHanded, unmarked>>

\* The host refuses StartTurn, also when idle: it works on another Turn, or the Thread's harness is
\* turned off or isn't running.
\* settleUndelivered in ThreadTurns.ts.
HostRefuses(t) ==
    /\ t \in handing
    /\ connected
    /\ handing' = handing \ {t}
    /\ IF Mutant("IdleHostRefusalIgnored") /\ hostTurn = NoTurn
       THEN UNCHANGED <<phase, delivering, started, queued>>
       ELSE Refuse(t, delivering, Ev(IF hostTurn = NoTurn THEN "refused" ELSE "busy"))
    /\ unmarked' = (unmarked \/ (hostTurn # NoTurn /\ LooksFailed(t)))
    /\ UNCHANGED <<replying, hostTurn, journal, connected,
                   partOnFailed, interruptedHanded>>

\* dispatch: the reply arrives; a Turn that ended meanwhile is stopped on the host.
GlassGetsReply(t) ==
    /\ t \in replying
    /\ connected
    /\ replying' = replying \ {t}
    /\ IF phase[t] \in Endings /\ hostTurn = t
       THEN /\ Len(journal) < MaxJournal
            /\ hostTurn' = NoTurn
            /\ journal' = Append(journal, [turn |-> t, kind |-> "end", ending |-> "Stopped"])
       ELSE UNCHANGED <<hostTurn, journal>>
    /\ UNCHANGED <<phase, delivering, handing,
                   connected, queued, started, partOnFailed, interruptedHanded, unmarked>>

\* boundHostCall: the host took the Turn but didn't answer in time.
DeliveryTimesOut(t) ==
    /\ t \in replying
    /\ connected
    /\ replying' = replying \ {t}
    /\ Refuse(t, delivering, Ev("refused"))
    /\ UNCHANGED <<handing, hostTurn, journal, connected,
                   partOnFailed, interruptedHanded, unmarked>>

AgentWritesPart ==
    /\ hostTurn # NoTurn
    /\ Len(journal) < MaxJournal
    /\ journal' = Append(journal, [turn |-> hostTurn, kind |-> "part", ending |-> "none"])
    /\ UNCHANGED <<phase, calls, hostTurn, connected, queued,
                   started, partOnFailed, interruptedHanded, unmarked>>

\* The harness starts a Turn by itself, such as for background work reporting back.
AgentStartsTurn ==
    /\ hostTurn = NoTurn
    /\ started < Own
    /\ ~OwnTurnBegan
    /\ Len(journal) < MaxJournal
    /\ journal' = Append(journal, [turn |-> Own, kind |-> "start", ending |-> "none"])
    /\ hostTurn' = Own
    /\ UNCHANGED <<phase, calls, connected, queued, started,
                   partOnFailed, interruptedHanded, unmarked>>

AgentEndsTurn(e) ==
    /\ hostTurn # NoTurn
    /\ Len(journal) < MaxJournal
    /\ journal' = Append(journal, [turn |-> hostTurn, kind |-> "end", ending |-> e])
    /\ hostTurn' = NoTurn
    /\ UNCHANGED <<phase, calls, connected, queued, started,
                   partOnFailed, interruptedHanded, unmarked>>

\* save and writeApplied in Transcripts.ts.
GlassSavesJournal ==
    /\ connected
    /\ journal # <<>>
    /\ LET event == Head(journal) IN
       /\ journal' = Tail(journal)
       /\ IF event.kind = "start"
          THEN /\ phase' = [t \in Turns |-> IF t = Own THEN "delivered"
                                            ELSE IF phase[t] \in Running
                                            THEN Step(phase[t], Ev("displaced"))
                                            ELSE phase[t]]
               /\ unmarked' = (unmarked \/ \E t \in Turns : LooksFailed(t))
               /\ UNCHANGED <<delivering, started, queued, partOnFailed>>
          ELSE IF event.kind = "part"
          THEN /\ IF ~TakesParts(phase[event.turn]) /\ ~Mutant("PartsWrittenAfterFailure")
                  THEN UNCHANGED partOnFailed
                  ELSE partOnFailed' = (partOnFailed \/ phase[event.turn] \in {"Failed", "Undelivered"})
               /\ UNCHANGED <<phase, delivering, started, queued, unmarked>>
          ELSE /\ Settle(Apply(event.turn, HostEnded(event.ending)), delivering)
               /\ UNCHANGED <<partOnFailed, unmarked>>
    /\ UNCHANGED <<handing, replying, hostTurn, connected, interruptedHanded>>

\* stop and stopHost in ThreadTurns.ts. StopTurn answers false when the host doesn't have the Turn.
YouStop ==
    \E t \in Unfinished :
        /\ LET asked == Step(phase[t], Ev("stop")) IN
           IF asked = "stopping" /\ connected /\ hostTurn = t
           THEN /\ Len(journal) < MaxJournal
                /\ hostTurn' = NoTurn
                /\ journal' = Append(journal, [turn |-> t, kind |-> "end", ending |-> "Stopped"])
                /\ phase' = [phase EXCEPT ![t] = asked]
           ELSE /\ phase' = [phase EXCEPT ![t] =
                     IF asked = "stopping"
                     THEN Step(asked, Ev("notOnHost"))
                     ELSE asked]
                /\ UNCHANGED <<hostTurn, journal>>
        /\ UNCHANGED <<calls, started, queued, connected, partOnFailed, interruptedHanded, unmarked>>

\* The connection drops. whileOpen fails the StartTurn calls on it, so their hand-over is lost.
ConnectionDrops ==
    /\ connected
    /\ connected' = FALSE
    /\ phase' = [t \in Turns |-> IF t \in handing \cup replying
                                 THEN Step(phase[t], Ev("deliveryLost"))
                                 ELSE phase[t]]
    /\ handing' = {}
    /\ replying' = {}
    /\ UNCHANGED <<delivering, hostTurn, journal, queued, started, partOnFailed,
                   interruptedHanded, unmarked>>

\* advance with notOnHost for each Turn in which.
LoseHost(which) ==
    phase' = [t \in Turns |-> IF t \in which THEN Step(phase[t], Ev("notOnHost")) ELSE phase[t]]

\* serve (the lost stream) in ThreadTurns.ts; advanceThreads with notOnHost in Transcripts.ts.
GlassCutsOffLostHost ==
    /\ ~connected
    /\ LoseHost(Unfinished)
    /\ UNCHANGED <<delivering, handing, replying, hostTurn,
                   journal, connected, queued, started, partOnFailed, interruptedHanded, unmarked>>

Carried(t) ==
    \/ hostTurn = t
    \/ \E i \in 1..Len(journal) : journal[i].turn = t /\ journal[i].kind = "end"

\* placeLostTurn in apps/server/src/Sandboxes.ts on the next connection.
GlassReconnects ==
    /\ ~connected
    /\ connected' = TRUE
    /\ LoseHost({t \in Turns : phase[t] \in {"delivered", "stopping"} /\ ~Carried(t)})
    /\ UNCHANGED <<delivering, handing, replying, hostTurn, journal, queued, started,
                   partOnFailed, interruptedHanded, unmarked>>

AgentHostReplaced ==
    /\ ~connected
    /\ connected' = TRUE
    /\ hostTurn' = NoTurn
    /\ journal' = <<>>
    /\ LoseHost({t \in Turns : phase[t] \in {"delivered", "stopping"}})
    /\ UNCHANGED <<delivering, handing, replying, queued, started, partOnFailed,
                   interruptedHanded, unmarked>>

\* carriedOn in apps/server/src/LocalAgentHost.ts: the host has a Turn, and it is Glass's one.
HostKept == \E u \in Turns : Carried(u) /\ \A t \in Unfinished : t = u

\* serve in ThreadTurns.ts: advance with glassRestarted for every Turn unfinished before restarted,
\* then notOnHost for those whose host is gone.
GlassRestarts ==
    LET kept == HostKept \/ Mutant("RestartKeepsLostTurns")
        restarted == [t \in Turns |-> IF phase[t] \in Running
                                      THEN Step(phase[t], Ev("glassRestarted"))
                                      ELSE phase[t]]
        after == [t \in Turns |-> IF ~kept /\ restarted[t] \in Running
                                  THEN Step(restarted[t], Ev("notOnHost"))
                                  ELSE restarted[t]]
    IN /\ connected' = TRUE
       /\ phase' = after
       /\ delivering' = {}
       /\ handing' = {}
       /\ replying' = {}
       /\ interruptedHanded' =
              (interruptedHanded \/ \E t \in Turns : phase[t] \in {"delivered", "stopping"}
                                                    /\ after[t] = "Interrupted")
       /\ UNCHANGED <<hostTurn, journal, queued, started, partOnFailed, unmarked>>

\* save in Transcripts.ts for one entry recover reads, with settle starting the head Queued message.
RecoverEntry(s, event, switched) ==
    IF event.kind = "start"
    THEN [s EXCEPT !.phase = [t \in Turns |-> IF t = Own THEN "delivered"
                                              ELSE IF s.phase[t] \in Running
                                              THEN Step(s.phase[t], Ev("displaced"))
                                              ELSE s.phase[t]]]
    ELSE IF event.kind = "part"
    THEN s
    ELSE LET t == event.turn
             after == [s.phase EXCEPT ![t] = Step(s.phase[t], HostEnded(event.ending))]
             next == s.started + 1
         IN IF /\ s.phase[t] \notin Endings \cup {"stopping"}
               /\ StartsNext(after[t], switched)
               /\ \A u \in Turns : after[u] \notin Running
               /\ s.queued > 0
               /\ s.started < MaxTurns
               /\ (next = Own => ~OwnTurnBegan)
            THEN [phase |-> [after EXCEPT ![next] = "sent"], queued |-> s.queued - 1,
                  started |-> next, delivering |-> {next}]
            ELSE [s EXCEPT !.phase = after]

RECURSIVE RecoverAll(_, _, _)
RecoverAll(s, entries, switched) ==
    IF entries = <<>>
    THEN s
    ELSE RecoverAll(RecoverEntry(s, Head(entries), switched), Tail(entries), switched)

\* resumeThreads in LocalAgentHost.ts finds the local host dead, and recover saves its journal and
\* cuts off the Turn still running there. serve advances the Turns unfinished before with
\* glassRestarted, then notOnHost.
GlassRestartsWithoutHost ==
    \E switched \in BOOLEAN :
    LET s == RecoverAll([phase |-> phase, queued |-> queued, started |-> started,
                         delivering |-> {}], journal, switched)
        restarted == [t \in Turns |-> IF t \in Unfinished
                                      THEN Step(s.phase[t], Ev("glassRestarted"))
                                      ELSE s.phase[t]]
        cutOff == IF Mutant("RestartMissesRecoveredTurns") THEN Unfinished ELSE Turns
        after == [t \in Turns |-> IF t \in cutOff /\ restarted[t] \in Running
                                  THEN Step(restarted[t], Ev("notOnHost"))
                                  ELSE restarted[t]]
    IN /\ connected' = TRUE
       /\ hostTurn' = NoTurn
       /\ journal' = <<>>
       /\ phase' = after
       /\ delivering' = s.delivering
       /\ handing' = {}
       /\ replying' = {}
       /\ queued' = s.queued
       /\ started' = s.started
       /\ interruptedHanded' =
              (interruptedHanded \/ \E t \in Turns : phase[t] \in {"delivered", "stopping"}
                                                    /\ after[t] = "Interrupted")
       /\ UNCHANGED <<partOnFailed, unmarked>>

Next ==
    \/ YouSend
    \/ YouSendQueued
    \/ \E t \in Turns : PrepareFails(t)
    \/ \E t \in Turns : HandOver(t)
    \/ \E t \in Turns : HostAccepts(t)
    \/ \E t \in Turns : HostRefuses(t)
    \/ \E t \in Turns : GlassGetsReply(t)
    \/ \E t \in Turns : DeliveryTimesOut(t)
    \/ AgentWritesPart
    \/ AgentStartsTurn
    \/ \E e \in HostEndings : AgentEndsTurn(e)
    \/ GlassSavesJournal
    \/ YouStop
    \/ ConnectionDrops
    \/ GlassCutsOffLostHost
    \/ GlassReconnects
    \/ AgentHostReplaced
    \/ GlassRestarts
    \/ GlassRestartsWithoutHost

Spec == Init /\ [][Next]_vars

OneRunningTurn == Cardinality(Unfinished) <= 1

NoPartsAfterFailure == ~partOnFailed

Owned(t) ==
    \/ hostTurn = t
    \/ t \in delivering \cup handing \cup replying
    \/ Carried(t)

RunningTurnsEnd == \A t \in Unfinished : Owned(t)

InterruptedNeverHandedOver == ~interruptedHanded

TurnedAwaySaysSo == ~unmarked

SentTurnsGetDelivered == \A t \in Turns : phase[t] = "sent" => t \in delivering

FinalEndingsStay ==
    [][\A t \in Turns : phase[t] \in Final => phase'[t] = phase[t]]_vars
==============================================================================
