---------------------------- MODULE ThreadRemoval ----------------------------
EXTENDS Naturals, Sequences

CONSTANTS MaxFailures, MaxCrashes, MaxDeliveries, Broken

VARIABLES
    place,
    saved,
    held,
    at,
    up,
    served,
    hosting,
    turnRows,
    hostTurn,
    delivery,
    reachable,
    lostCheck,
    failures,
    crashes,
    deliveries

vars == <<place, saved, held, at, up, served, hosting, turnRows, hostTurn, delivery,
          reachable, lostCheck, failures, crashes, deliveries>>

Mutant(name) == name \in Broken

Steps ==
    IF Mutant("RowBeforeHosting") THEN <<"stop", "rows", "stopAgain", "row", "hosting">>
    ELSE IF Mutant("NoSecondStop") THEN <<"stop", "hosting", "rows", "row">>
    ELSE <<"stop", "hosting", "rows", "stopAgain", "row">>

Idle == 0

Doing(step) == up /\ at # Idle /\ Steps[at] = step

Advance ==
    IF at = Len(Steps)
    THEN /\ at' = Idle
         /\ held' = "removed"
    ELSE /\ at' = at + 1
         /\ UNCHANGED held

Reaches ==
    \/ place = "local" /\ served
    \/ place = "sandbox" /\ reachable /\ hosting = "present"

StopOnHost == hostTurn' = (hostTurn /\ ~Reaches)

Init ==
    /\ place \in {"local", "sandbox"}
    /\ saved = "active"
    /\ held = "active"
    /\ at = Idle
    /\ up = TRUE
    /\ served = TRUE
    /\ hosting = "present"
    /\ turnRows = TRUE
    /\ hostTurn = FALSE
    /\ delivery = "none"
    /\ reachable = TRUE
    /\ lostCheck = FALSE
    /\ failures = 0
    /\ crashes = 0
    /\ deliveries = 0

YouRemove ==
    /\ up
    /\ served
    /\ held \in {"active", "failed"}
    /\ saved' = IF held = "active" /\ ~Mutant("RemovingNotSaved") THEN "removing" ELSE saved
    /\ held' = "removing"
    /\ at' = 1
    /\ UNCHANGED <<place, up, served, hosting, turnRows, hostTurn, delivery, reachable,
                   lostCheck, failures, crashes, deliveries>>

FirstStop ==
    /\ Doing("stop")
    /\ StopOnHost
    /\ Advance
    /\ UNCHANGED <<place, saved, up, served, hosting, turnRows, delivery, reachable, lostCheck,
                   failures, crashes, deliveries>>

RemoveHosting ==
    /\ Doing("hosting")
    /\ hosting' = "gone"
    /\ hostTurn' = (hostTurn /\ place = "local")
    /\ Advance
    /\ UNCHANGED <<place, saved, up, served, turnRows, delivery, reachable, lostCheck,
                   failures, crashes, deliveries>>

DeleteTurnRows ==
    /\ Doing("rows")
    /\ turnRows' = FALSE
    /\ Advance
    /\ UNCHANGED <<place, saved, up, served, hosting, hostTurn, delivery, reachable, lostCheck,
                   failures, crashes, deliveries>>

SecondStop ==
    /\ Doing("stopAgain")
    /\ StopOnHost
    /\ Advance
    /\ UNCHANGED <<place, saved, up, served, hosting, turnRows, delivery, reachable, lostCheck,
                   failures, crashes, deliveries>>

DeleteRow ==
    /\ Doing("row")
    /\ saved' = "gone"
    /\ Advance
    /\ UNCHANGED <<place, up, served, hosting, turnRows, hostTurn, delivery, reachable, lostCheck,
                   failures, crashes, deliveries>>

StepFails ==
    /\ up
    /\ at # Idle
    /\ Steps[at] \in {"hosting", "rows", "row"}
    /\ failures < MaxFailures
    /\ failures' = failures + 1
    /\ hosting' = IF Steps[at] = "hosting" THEN "partial" ELSE hosting
    /\ held' = IF Mutant("FailureBringsBack") THEN "active" ELSE "failed"
    /\ at' = Idle
    /\ UNCHANGED <<place, saved, up, served, turnRows, hostTurn, delivery, reachable, lostCheck,
                   crashes, deliveries>>

ClaimTurn ==
    /\ up
    /\ served
    /\ held = "active"
    /\ turnRows
    /\ delivery = "none"
    /\ deliveries < MaxDeliveries
    /\ delivery' = "claimed"
    /\ deliveries' = deliveries + 1
    /\ UNCHANGED <<place, saved, held, at, up, served, hosting, turnRows, hostTurn, reachable,
                   lostCheck, failures, crashes>>

SendTurn ==
    /\ up
    /\ delivery = "claimed"
    /\ delivery' = IF turnRows THEN "sent" ELSE "none"
    /\ UNCHANGED <<place, saved, held, at, up, served, hosting, turnRows, hostTurn, reachable,
                   lostCheck, failures, crashes, deliveries>>

HostAccepts ==
    /\ up
    /\ delivery = "sent"
    /\ place = "local" \/ (reachable /\ hosting = "present")
    /\ hostTurn' = TRUE
    /\ delivery' = "accepted"
    /\ UNCHANGED <<place, saved, held, at, up, served, hosting, turnRows, reachable, lostCheck,
                   failures, crashes, deliveries>>

CheckStillRunning ==
    /\ up
    /\ delivery = "accepted"
    /\ IF turnRows THEN UNCHANGED hostTurn ELSE StopOnHost
    /\ delivery' = "none"
    /\ UNCHANGED <<place, saved, held, at, up, served, hosting, turnRows, reachable, lostCheck,
                   failures, crashes, deliveries>>

SandboxLost ==
    /\ place = "sandbox"
    /\ reachable
    /\ reachable' = FALSE
    /\ UNCHANGED <<place, saved, held, at, up, served, hosting, turnRows, hostTurn, delivery,
                   lostCheck, failures, crashes, deliveries>>

SandboxBack ==
    /\ ~reachable
    /\ reachable' = TRUE
    /\ UNCHANGED <<place, saved, held, at, up, served, hosting, turnRows, hostTurn, delivery,
                   lostCheck, failures, crashes, deliveries>>

GlassCrashes ==
    /\ up
    /\ crashes < MaxCrashes
    /\ up' = FALSE
    /\ served' = FALSE
    /\ at' = Idle
    /\ delivery' = "none"
    /\ lostCheck' = (lostCheck \/ (delivery = "accepted" /\ saved = "gone"))
    /\ crashes' = crashes + 1
    /\ UNCHANGED <<place, saved, held, hosting, turnRows, hostTurn, reachable, failures,
                   deliveries>>

GlassStarts ==
    /\ ~up
    /\ up' = TRUE
    /\ held' = CASE saved = "active" -> "active"
                 [] saved = "removing" ->
                        IF Mutant("LoadsRemovingAsActive") THEN "active" ELSE "removing"
                 [] OTHER -> "removed"
    /\ at' = IF Mutant("RemovalBeforeServe") /\ saved = "removing" THEN 1 ELSE Idle
    /\ UNCHANGED <<place, saved, served, hosting, turnRows, hostTurn, delivery, reachable,
                   lostCheck, failures, crashes, deliveries>>

GlassServes ==
    /\ up
    /\ ~served
    /\ served' = TRUE
    /\ at' = IF held = "removing" /\ at = Idle /\ ~Mutant("NoResumeAtStart") THEN 1 ELSE at
    /\ UNCHANGED <<place, saved, held, up, hosting, turnRows, hostTurn, delivery, reachable,
                   lostCheck, failures, crashes, deliveries>>

YouRetry == held = "failed" /\ YouRemove

Next ==
    \/ YouRemove
    \/ FirstStop
    \/ RemoveHosting
    \/ DeleteTurnRows
    \/ SecondStop
    \/ DeleteRow
    \/ StepFails
    \/ ClaimTurn
    \/ SendTurn
    \/ HostAccepts
    \/ CheckStillRunning
    \/ SandboxLost
    \/ SandboxBack
    \/ GlassCrashes
    \/ GlassStarts
    \/ GlassServes

Spec ==
    /\ Init
    /\ [][Next]_vars
    /\ WF_vars(FirstStop)
    /\ WF_vars(RemoveHosting)
    /\ WF_vars(DeleteTurnRows)
    /\ WF_vars(SecondStop)
    /\ WF_vars(DeleteRow)
    /\ WF_vars(GlassStarts)
    /\ WF_vars(GlassServes)
    /\ WF_vars(YouRetry)

TypeOK ==
    /\ place \in {"local", "sandbox"}
    /\ saved \in {"active", "removing", "gone"}
    /\ held \in {"active", "removing", "failed", "removed"}
    /\ at \in 0..Len(Steps)
    /\ hosting \in {"present", "partial", "gone"}
    /\ delivery \in {"none", "claimed", "sent", "accepted"}

NeverBackHalfRemoved == up /\ held = "active" => hosting = "present" /\ turnRows

NoOrphanedHosting == saved = "gone" => hosting = "gone"

RemovalNeverStuck == up /\ served /\ saved = "removing" => at # Idle \/ held = "failed"

NoTurnOnRemovedThread ==
    saved = "gone" /\ hostTurn => (up /\ delivery = "accepted") \/ lostCheck

NoTurnOutlivesCrash == saved = "gone" /\ hostTurn => up /\ delivery = "accepted"

RemovalFinishes == saved = "removing" ~> saved = "gone"
==============================================================================
