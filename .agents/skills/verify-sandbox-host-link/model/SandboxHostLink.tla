--------------------------- MODULE SandboxHostLink ---------------------------
EXTENDS Naturals

CONSTANTS MaxTurns, MaxHosts, Broken

Turns == 1..MaxTurns
None == 0

VARIABLES
    host,
    hostUp,
    compatible,
    hostTurn,
    pendingEnd,
    replacing,
    position,
    following,
    running,
    phase,
    delivering,
    inFlight,
    callOpen,
    replied,
    started,
    ranOn,
    cutOffUnsent,
    ranMisended

vars == <<host, hostUp, compatible, hostTurn, pendingEnd, replacing, position, following,
          running, phase, delivering, inFlight, callOpen, replied, started, ranOn, cutOffUnsent,
          ranMisended>>

hostVars == <<host, hostUp, compatible, hostTurn, pendingEnd>>

callVars == <<delivering, inFlight, callOpen, replied>>

checks == <<cutOffUnsent, ranMisended>>

Mutant(name) == name \in Broken

Init ==
    /\ host = 1
    /\ hostUp = TRUE
    /\ compatible = TRUE
    /\ hostTurn = None
    /\ pendingEnd = None
    /\ replacing = FALSE
    /\ position = None
    /\ following = None
    /\ running = None
    /\ phase = "none"
    /\ delivering = None
    /\ inFlight = None
    /\ callOpen = FALSE
    /\ replied = FALSE
    /\ started = 0
    /\ ranOn = [t \in Turns |-> None]
    /\ cutOffUnsent = FALSE
    /\ ranMisended = FALSE

\* Glass ends the running Turn. A Turn an agent host ran must end Cut off; only a Turn handed over
\* to a host may.
EndRunning(ending) ==
    /\ running' = None
    /\ phase' = "none"
    /\ cutOffUnsent' = (cutOffUnsent \/ (ending = "CutOff" /\ phase = "sent"))
    /\ ranMisended' = (ranMisended \/ (ending # "CutOff" /\ ranOn[running] # None))

\* startOrQueue in apps/server/src/Transcripts.ts saves the Turn as sent; deliver starts.
YouSendMessage ==
    /\ running = None
    /\ started < MaxTurns
    /\ started' = started + 1
    /\ running' = started + 1
    /\ phase' = "sent"
    /\ delivering' = started + 1
    /\ UNCHANGED <<hostVars, replacing, position, following, inFlight, callOpen, replied, ranOn,
                   checks>>

\* dispatch in apps/server/src/ThreadTurns.ts: handOver is saved, then StartTurn is called on the
\* connection prepareHost returned.
GlassHandsOver ==
    /\ delivering # None
    /\ inFlight = None
    /\ following = host
    /\ IF running = delivering /\ phase = "sent"
       THEN /\ phase' = IF Mutant("HandOverSavedAfterReply") THEN phase ELSE "delivered"
            /\ inFlight' = delivering
            /\ callOpen' = TRUE
            /\ UNCHANGED delivering
       ELSE /\ delivering' = None
            /\ UNCHANGED <<phase, inFlight, callOpen>>
    /\ UNCHANGED <<hostVars, replacing, position, following, running, replied, started, ranOn,
                   checks>>

\* deliver: preparing the host fails before the hand-over (settleUndelivered with refused).
PrepareFails ==
    /\ delivering # None
    /\ inFlight = None
    /\ following # host
    /\ delivering' = None
    /\ IF running = delivering THEN EndRunning("Failed") ELSE UNCHANGED <<running, phase, checks>>
    /\ UNCHANGED <<hostVars, replacing, position, following, inFlight, callOpen, replied, started,
                   ranOn>>

\* The agent host accepting StartTurn (apps/server/src/agentHost/handlers.ts).
HostTakesTurn ==
    /\ inFlight # None
    /\ callOpen
    /\ following = host
    /\ hostTurn = None
    /\ ~replied
    /\ hostTurn' = inFlight
    /\ ranOn' = [ranOn EXCEPT ![inFlight] = host]
    /\ replied' = TRUE
    /\ UNCHANGED <<host, hostUp, compatible, pendingEnd, replacing, position, following, running,
                   phase, delivering, inFlight, callOpen, started, checks>>

GlassGetsReply ==
    /\ replied
    /\ callOpen
    /\ following = host
    /\ delivering' = IF delivering = inFlight THEN None ELSE delivering
    /\ inFlight' = None
    /\ callOpen' = FALSE
    /\ replied' = FALSE
    /\ phase' = IF running = inFlight THEN "delivered" ELSE phase
    /\ UNCHANGED <<hostVars, replacing, position, following, running, started, ranOn, checks>>

\* whileOpen: a StartTurn call on a released connection fails, and settleUndelivered records the
\* lost hand-over (deliveryLost).
CallFails ==
    /\ inFlight # None
    /\ ~callOpen
    /\ delivering' = IF delivering = inFlight THEN None ELSE delivering
    /\ inFlight' = None
    /\ replied' = FALSE
    /\ IF running = inFlight
       THEN EndRunning(IF Mutant("LostHandOverFails") THEN "Failed" ELSE "CutOff")
       ELSE UNCHANGED <<running, phase, checks>>
    /\ UNCHANGED <<hostVars, replacing, position, following, callOpen, started, ranOn>>

AgentEndsTurn ==
    /\ hostTurn # None
    /\ pendingEnd = None
    /\ pendingEnd' = hostTurn
    /\ hostTurn' = None
    /\ UNCHANGED <<host, hostUp, compatible, replacing, position, following, running, phase,
                   callVars, started, ranOn, checks>>

\* followJournal in apps/server/src/hostJournal.ts; save in Transcripts.ts.
GlassSavesJournal ==
    /\ following = host
    /\ pendingEnd # None
    /\ pendingEnd' = None
    /\ IF running = pendingEnd
       THEN /\ running' = None
            /\ phase' = "none"
       ELSE UNCHANGED <<running, phase>>
    /\ UNCHANGED <<host, hostUp, compatible, hostTurn, replacing, position, following, callVars,
                   started, ranOn, checks>>

\* The acquireRelease release in follow: the connection closes and its pending calls will fail.
Release ==
    /\ following' = None
    /\ callOpen' = FALSE

ConnectionDrops ==
    /\ following # None
    /\ Release
    /\ UNCHANGED <<hostVars, replacing, position, running, phase, delivering, inFlight, replied,
                   started, ranOn, checks>>

SandboxRestartsHost ==
    /\ hostUp
    /\ host < MaxHosts
    /\ host' = host + 1
    /\ UNCHANGED hostUp
    /\ compatible' = TRUE
    /\ hostTurn' = None
    /\ pendingEnd' = None
    /\ IF following # None THEN Release ELSE UNCHANGED <<following, callOpen>>
    /\ UNCHANGED <<replacing, position, running, phase, delivering, inFlight, replied, started,
                   ranOn, checks>>

GlassFindsOtherProtocol ==
    /\ following = None
    /\ ~compatible
    /\ ~replacing
    /\ replacing' = TRUE
    /\ UNCHANGED <<hostVars, position, following, running, phase, callVars, started, ranOn,
                   checks>>

GlassStopsOldHost ==
    /\ following = None
    /\ replacing
    /\ hostUp
    /\ hostUp' = FALSE
    /\ hostTurn' = None
    /\ pendingEnd' = None
    /\ UNCHANGED <<host, compatible, replacing, position, following, running, phase, callVars,
                   started, ranOn, checks>>

GlassStartsNewHost ==
    /\ following = None
    /\ replacing
    /\ host < MaxHosts
    /\ host' = host + 1
    /\ hostUp' = TRUE
    /\ compatible' = TRUE
    /\ hostTurn' = None
    /\ pendingEnd' = None
    /\ UNCHANGED <<replacing, position, following, running, phase, callVars, started, ranOn,
                   checks>>

Carried(t) == t \in {hostTurn, pendingEnd} \/ (Mutant("SameHostKeepsLostTurn") /\ position = host)

\* placeLostTurn: only a Turn handed over to a host is asked about.
Asked == phase = "delivered" \/ Mutant("PlacesSentTurn")

\* connection in follow: greet, clearing replacingHost, placeLostTurn with UnacknowledgedTurns
\* and notOnHost, followFrom.
GlassFollowsHost ==
    /\ following = None
    /\ hostUp
    /\ compatible
    /\ replacing' = FALSE
    /\ following' = host
    /\ position' = host
    /\ IF running # None /\ Asked /\ ~Carried(running) /\ ~Mutant("NewHostKeepsLostTurn")
       THEN EndRunning("CutOff")
       ELSE UNCHANGED <<running, phase, checks>>
    /\ UNCHANGED <<hostVars, callVars, started, ranOn>>

\* change publishing to lost; serve (the lost stream) and advanceThreads with notOnHost.
GlassCutsOffLostHost ==
    /\ following = None
    /\ running # None
    /\ phase = "delivered" \/ Mutant("PlacesSentTurn")
    /\ EndRunning("CutOff")
    /\ UNCHANGED <<hostVars, replacing, position, following, callVars, started, ranOn>>

\* The links built from savedSandboxes; resume; serve with restarted and advance with
\* glassRestarted, a resumed Sandbox Thread's host kept: a Turn never handed over is interrupted.
GlassRestarts(newBuild) ==
    /\ following' = None
    /\ delivering' = None
    /\ inFlight' = None
    /\ callOpen' = FALSE
    /\ replied' = FALSE
    /\ compatible' = (compatible /\ ~newBuild)
    /\ replacing' = (replacing /\ ~Mutant("ReplacingKeptInMemory"))
    /\ IF running # None /\ phase = "sent"
       THEN EndRunning("Interrupted")
       ELSE UNCHANGED <<running, phase, checks>>
    /\ UNCHANGED <<host, hostUp, hostTurn, pendingEnd, position, started, ranOn>>

Next ==
    \/ YouSendMessage
    \/ GlassHandsOver
    \/ PrepareFails
    \/ HostTakesTurn
    \/ GlassGetsReply
    \/ CallFails
    \/ AgentEndsTurn
    \/ GlassSavesJournal
    \/ ConnectionDrops
    \/ SandboxRestartsHost
    \/ GlassFindsOtherProtocol
    \/ GlassStopsOldHost
    \/ GlassStartsNewHost
    \/ GlassFollowsHost
    \/ GlassCutsOffLostHost
    \/ \E newBuild \in BOOLEAN : GlassRestarts(newBuild)

Spec == Init /\ [][Next]_vars

DownHostGetsReplaced == ~hostUp => replacing

RunningTurnIsOnFollowedHost ==
    following = host /\ running # None =>
        running \in {hostTurn, pendingEnd, delivering}

LostHostTurnsEnd ==
    following = host /\ running # None /\ running # delivering /\ ranOn[running] # None =>
        ranOn[running] = host

CutOffTurnsWereHandedOver == ~cutOffUnsent

RanTurnsEndCutOff == ~ranMisended
==============================================================================
