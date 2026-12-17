---------------------------- MODULE TurnLifecycle ----------------------------
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS MaxTurns, MaxQueued, MaxJournal, Broken

Turns == 1..MaxTurns
NoTurn == 0
Endings == {"Done", "Failed", "Stopped", "CutOff", "Interrupted"}
Final == Endings \ {"CutOff"}
HostEndings == {"Done", "Failed", "Stopped"}
Running == {"sent", "delivered", "stopping"}

VARIABLES
    phase,
    redelivers,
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
    held

vars == <<phase, redelivers, delivering, handing, replying, held,
          hostTurn, journal, connected, queued, started, partOnFailed, interruptedHanded>>

calls == <<delivering, handing, replying, held>>

Mutant(name) == name \in Broken

Unfinished == {t \in Turns : phase[t] \in Running}

Ev(type) == [type |-> type, ending |-> "none"]
HostEnded(e) == [type |-> "hostEnded", ending |-> e]

\* stepTurn in apps/server/src/turnState.ts.
Step(p, r, ev) ==
    IF p \in Endings
    THEN IF ev.type = "hostEnded" /\ (p = "CutOff" \/ Mutant("FinalEndingsOverwritable"))
         THEN ev.ending ELSE p
    ELSE IF p = "stopping"
    THEN CASE ev.type \in {"refused", "deliveryLost", "notOnHost"} -> "Stopped"
           [] ev.type = "hostEnded" ->
                IF ev.ending = "Stopped" /\ r /\ Mutant("StopKeepsRetrying") THEN p ELSE ev.ending
           [] OTHER -> p
    ELSE IF p = "sent"
    THEN CASE ev.type = "handOver" -> "delivered"
           [] ev.type = "refused" -> IF r THEN p ELSE "Failed"
           [] ev.type = "stop" -> "Stopped"
           [] ev.type = "glassRestarted" -> IF r THEN p ELSE "Interrupted"
           [] ev.type = "hostEnded" -> IF r /\ ev.ending = "Stopped" THEN p ELSE ev.ending
           [] OTHER -> p
    ELSE CASE ev.type = "refused" -> IF r THEN "sent" ELSE "Failed"
           [] ev.type = "deliveryLost" -> IF r THEN p ELSE "CutOff"
           [] ev.type = "stop" -> "stopping"
           [] ev.type = "notOnHost" ->
                IF r /\ ~Mutant("RetriedTurnsCutOff") THEN "sent" ELSE "CutOff"
           [] ev.type = "glassRestarted" ->
                IF Mutant("RestartInterruptsHandedTurns") /\ ~r THEN "Interrupted" ELSE p
           [] ev.type = "hostEnded" -> IF r /\ ev.ending = "Stopped" THEN p ELSE ev.ending
           [] OTHER -> p

\* The redeliver effect of stepTurn: advance in Transcripts.ts publishes the Turn to deliver again.
Redelivered(p, after, ev) ==
    /\ after = "sent"
    /\ \/ ev.type = "glassRestarted"
       \/ ev.type = "notOnHost" /\ p # "sent"

TakesParts(p) == p # "Failed"

Init ==
    /\ phase = [t \in Turns |-> "unstarted"]
    /\ redelivers = [t \in Turns |-> FALSE]
    /\ delivering = {}
    /\ held = {}
    /\ handing = {}
    /\ replying = {}
    /\ hostTurn = NoTurn
    /\ journal = <<>>
    /\ connected = TRUE
    /\ queued = 0
    /\ started = 0
    /\ partOnFailed = FALSE
    /\ interruptedHanded = FALSE

CanStart == started < MaxTurns

\* insertTurn in apps/server/src/Transcripts.ts: a Turn Glass starts is sent.
StartTurn(r) ==
    LET t == started + 1 IN
    /\ phase' = [phase EXCEPT ![t] = "sent"]
    /\ redelivers' = [redelivers EXCEPT ![t] = r]
    /\ delivering' = delivering \cup {t}
    /\ started' = t

\* settle in Transcripts.ts: a Turn that ends Done or Failed starts the head Queued
\* message, unless you were stopping it.
Settle(after, pending) ==
    IF /\ \E t \in Turns : phase[t] \notin Endings \cup {"stopping"} /\ after[t] \in {"Done", "Failed"}
       /\ \A u \in Turns : after[u] \notin Running
       /\ queued > 0
       /\ CanStart
    THEN /\ phase' = [after EXCEPT ![started + 1] = "sent"]
         /\ redelivers' = [redelivers EXCEPT ![started + 1] = FALSE]
         /\ delivering' = pending \cup {started + 1}
         /\ started' = started + 1
         /\ queued' = queued - 1
    ELSE /\ phase' = after
         /\ delivering' = pending
         /\ UNCHANGED <<redelivers, started, queued>>

Apply(t, ev) == [phase EXCEPT ![t] = Step(phase[t], redelivers[t], ev)]

\* settleUndelivered in ThreadTurns.ts: a refused Turn that redelivers stays sent, pending, until
\* Glass restarts.
Refuse(t, pending) ==
    LET after == Apply(t, Ev("refused")) IN
    /\ Settle(after, pending)
    /\ held' = IF after[t] = "sent" THEN held \cup {t} ELSE held

\* send and sendQueued in apps/server/src/threadState.ts.
YouSend ==
    IF Unfinished = {} \/ Mutant("SendIgnoresRunningTurn")
    THEN /\ CanStart
         /\ StartTurn(FALSE)
         /\ UNCHANGED <<handing, replying, held, hostTurn, journal,
                        connected, queued, partOnFailed, interruptedHanded>>
    ELSE /\ queued < MaxQueued
         /\ queued' = queued + 1
         /\ UNCHANGED <<phase, redelivers, calls, hostTurn, journal,
                        connected, started, partOnFailed, interruptedHanded>>

\* startIfIdle with redelivers in apps/server/src/Updates.ts.
GlobalChatStartsUpdate ==
    /\ Unfinished = {}
    /\ queued = 0
    /\ CanStart
    /\ StartTurn(TRUE)
    /\ UNCHANGED <<handing, replying, held, hostTurn, journal, connected,
                   queued, partOnFailed, interruptedHanded>>

YouSendQueued ==
    /\ Unfinished = {}
    /\ queued > 0
    /\ CanStart
    /\ StartTurn(FALSE)
    /\ queued' = queued - 1
    /\ UNCHANGED <<handing, replying, held, hostTurn, journal, connected,
                   partOnFailed, interruptedHanded>>

\* deliver in apps/server/src/ThreadTurns.ts: preparing the host fails before the hand-over.
PrepareFails(t) ==
    /\ t \in delivering
    /\ Refuse(t, delivering \ {t})
    /\ UNCHANGED <<handing, replying, hostTurn, journal, connected,
                   partOnFailed, interruptedHanded>>

\* dispatch in ThreadTurns.ts: handOver is saved before StartTurn is called.
HandOver(t) ==
    /\ t \in delivering
    /\ delivering' = delivering \ {t}
    /\ IF phase[t] = "sent"
       THEN /\ phase' = Apply(t, Ev("handOver"))
            /\ handing' = handing \cup {t}
       ELSE UNCHANGED <<phase, handing>>
    /\ UNCHANGED <<redelivers, replying, held, hostTurn, journal, connected,
                   queued, started, partOnFailed, interruptedHanded>>

\* startTurn in apps/server/src/agentHost/HostThreads.ts takes the Turn.
HostAccepts(t) ==
    /\ t \in handing
    /\ connected
    /\ hostTurn = NoTurn
    /\ hostTurn' = t
    /\ handing' = handing \ {t}
    /\ replying' = replying \cup {t}
    /\ UNCHANGED <<phase, redelivers, delivering, held, journal,
                   connected, queued, started, partOnFailed, interruptedHanded>>

\* The host refuses StartTurn, also when idle: it works on another Turn, or the Thread's harness is
\* turned off or isn't running.
\* settleUndelivered in ThreadTurns.ts.
HostRefuses(t) ==
    /\ t \in handing
    /\ connected
    /\ handing' = handing \ {t}
    /\ IF Mutant("IdleHostRefusalIgnored") /\ hostTurn = NoTurn
       THEN UNCHANGED <<phase, redelivers, delivering, started, queued, held>>
       ELSE Refuse(t, delivering)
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
    /\ UNCHANGED <<phase, redelivers, delivering, handing, held,
                   connected, queued, started, partOnFailed, interruptedHanded>>

\* boundHostCall: the host took the Turn but didn't answer in time.
DeliveryTimesOut(t) ==
    /\ t \in replying
    /\ connected
    /\ replying' = replying \ {t}
    /\ Refuse(t, delivering)
    /\ UNCHANGED <<handing, hostTurn, journal, connected,
                   partOnFailed, interruptedHanded>>

AgentWritesPart ==
    /\ hostTurn # NoTurn
    /\ Len(journal) < MaxJournal
    /\ journal' = Append(journal, [turn |-> hostTurn, kind |-> "part", ending |-> "none"])
    /\ UNCHANGED <<phase, redelivers, calls, hostTurn, connected, queued,
                   started, partOnFailed, interruptedHanded>>

AgentEndsTurn(e) ==
    /\ hostTurn # NoTurn
    /\ Len(journal) < MaxJournal
    /\ journal' = Append(journal, [turn |-> hostTurn, kind |-> "end", ending |-> e])
    /\ hostTurn' = NoTurn
    /\ UNCHANGED <<phase, redelivers, calls, connected, queued, started,
                   partOnFailed, interruptedHanded>>

\* save and writeApplied in Transcripts.ts.
GlassSavesJournal ==
    /\ connected
    /\ journal # <<>>
    /\ LET event == Head(journal) IN
       /\ journal' = Tail(journal)
       /\ IF event.kind = "part"
          THEN /\ IF ~TakesParts(phase[event.turn]) /\ ~Mutant("PartsWrittenAfterFailure")
                  THEN UNCHANGED partOnFailed
                  ELSE partOnFailed' = (partOnFailed \/ phase[event.turn] = "Failed")
               /\ UNCHANGED <<phase, redelivers, delivering, started, queued>>
          ELSE /\ Settle(Apply(event.turn, HostEnded(event.ending)), delivering)
               /\ UNCHANGED partOnFailed
    /\ UNCHANGED <<handing, replying, held, hostTurn, connected, interruptedHanded>>

\* stop and stopHost in ThreadTurns.ts. StopTurn answers false when the host doesn't have the Turn.
YouStop ==
    \E t \in Unfinished :
        /\ LET asked == Step(phase[t], redelivers[t], Ev("stop")) IN
           IF asked = "stopping" /\ connected /\ hostTurn = t
           THEN /\ Len(journal) < MaxJournal
                /\ hostTurn' = NoTurn
                /\ journal' = Append(journal, [turn |-> t, kind |-> "end", ending |-> "Stopped"])
                /\ phase' = [phase EXCEPT ![t] = asked]
           ELSE /\ phase' = [phase EXCEPT ![t] =
                     IF asked = "stopping"
                     THEN Step(asked, redelivers[t], Ev("notOnHost"))
                     ELSE asked]
                /\ UNCHANGED <<hostTurn, journal>>
        /\ UNCHANGED <<redelivers, calls, started, queued, connected, partOnFailed, interruptedHanded>>

\* The connection drops. whileOpen fails the StartTurn calls on it, so their hand-over is lost.
ConnectionDrops ==
    /\ connected
    /\ connected' = FALSE
    /\ phase' = [t \in Turns |-> IF t \in handing \cup replying
                                 THEN Step(phase[t], redelivers[t], Ev("deliveryLost"))
                                 ELSE phase[t]]
    /\ handing' = {}
    /\ replying' = {}
    /\ UNCHANGED <<redelivers, delivering, held, hostTurn, journal, queued, started, partOnFailed,
                   interruptedHanded>>

\* advance with notOnHost for each Turn in which.
LoseHost(which) ==
    LET after == [t \in Turns |-> IF t \in which
                                  THEN Step(phase[t], redelivers[t], Ev("notOnHost"))
                                  ELSE phase[t]]
    IN /\ phase' = after
       /\ delivering' =
              IF Mutant("LostTurnsWaitForRestart") THEN delivering
              ELSE delivering \cup {t \in which : Redelivered(phase[t], after[t], Ev("notOnHost"))}

\* serve (the lost stream) in ThreadTurns.ts; advanceThreads with notOnHost in Transcripts.ts.
GlassCutsOffLostHost ==
    /\ ~connected
    /\ LoseHost(Unfinished)
    /\ UNCHANGED <<redelivers, handing, replying, held, hostTurn,
                   journal, connected, queued, started, partOnFailed, interruptedHanded>>

Carried(t) ==
    \/ hostTurn = t
    \/ \E i \in 1..Len(journal) : journal[i].turn = t /\ journal[i].kind = "end"

\* placeLostTurn in apps/server/src/Sandboxes.ts on the next connection.
GlassReconnects ==
    /\ ~connected
    /\ connected' = TRUE
    /\ LoseHost({t \in Turns : phase[t] \in {"delivered", "stopping"} /\ ~Carried(t)})
    /\ UNCHANGED <<redelivers, handing, replying, held, hostTurn, journal, queued, started,
                   partOnFailed, interruptedHanded>>

AgentHostReplaced ==
    /\ ~connected
    /\ connected' = TRUE
    /\ hostTurn' = NoTurn
    /\ journal' = <<>>
    /\ LoseHost({t \in Turns : phase[t] \in {"delivered", "stopping"}})
    /\ UNCHANGED <<redelivers, handing, replying, held, queued, started, partOnFailed,
                   interruptedHanded>>

\* carriedOn in apps/server/src/LocalAgentHost.ts: the host has a Turn, and it is Glass's one.
HostKept == \E u \in Turns : Carried(u) /\ \A t \in Unfinished : t = u

\* serve in ThreadTurns.ts: advance with glassRestarted for every Turn unfinished before restarted,
\* then notOnHost for those whose host is gone.
GlassRestarts ==
    LET kept == HostKept \/ Mutant("RestartKeepsLostTurns")
        restarted == [t \in Turns |-> IF phase[t] \in Running
                                      THEN Step(phase[t], redelivers[t], Ev("glassRestarted"))
                                      ELSE phase[t]]
        after == [t \in Turns |-> IF ~kept /\ restarted[t] \in Running
                                  THEN Step(restarted[t], redelivers[t], Ev("notOnHost"))
                                  ELSE restarted[t]]
    IN /\ connected' = TRUE
       /\ phase' = after
       /\ delivering' =
              {t \in Turns : \/ Redelivered(phase[t], restarted[t], Ev("glassRestarted"))
                             \/ ~kept /\ Redelivered(restarted[t], after[t], Ev("notOnHost"))}
       /\ handing' = {}
       /\ replying' = {}
       /\ held' = {}
       /\ interruptedHanded' =
              (interruptedHanded \/ \E t \in Turns : phase[t] \in {"delivered", "stopping"}
                                                    /\ after[t] = "Interrupted")
       /\ UNCHANGED <<redelivers, hostTurn, journal, queued, started, partOnFailed>>

Next ==
    \/ YouSend
    \/ GlobalChatStartsUpdate
    \/ YouSendQueued
    \/ \E t \in Turns : PrepareFails(t)
    \/ \E t \in Turns : HandOver(t)
    \/ \E t \in Turns : HostAccepts(t)
    \/ \E t \in Turns : HostRefuses(t)
    \/ \E t \in Turns : GlassGetsReply(t)
    \/ \E t \in Turns : DeliveryTimesOut(t)
    \/ AgentWritesPart
    \/ \E e \in HostEndings : AgentEndsTurn(e)
    \/ GlassSavesJournal
    \/ YouStop
    \/ ConnectionDrops
    \/ GlassCutsOffLostHost
    \/ GlassReconnects
    \/ AgentHostReplaced
    \/ GlassRestarts

Spec == Init /\ [][Next]_vars

OneRunningTurn == Cardinality(Unfinished) <= 1

NoPartsAfterFailure == ~partOnFailed

RetriedTurnsSurviveLoss ==
    \A t \in Turns : redelivers[t] => phase[t] \notin {"CutOff", "Interrupted"}

Owned(t) ==
    \/ hostTurn = t
    \/ t \in delivering \cup handing \cup replying
    \/ Carried(t)

OrdinaryTurnsEnd == \A t \in Unfinished : ~redelivers[t] => Owned(t)

StoppedTurnsEnd == \A t \in Turns : phase[t] = "stopping" => Owned(t)

InterruptedNeverHandedOver == ~interruptedHanded

SentTurnsGetDelivered == \A t \in Turns : phase[t] = "sent" => t \in delivering \cup held

FinalEndingsStay ==
    [][\A t \in Turns : phase[t] \in Final => phase'[t] = phase[t]]_vars
==============================================================================
