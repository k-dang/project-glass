------------------------------ MODULE Undelivered ------------------------------
EXTENDS Naturals, Sequences

CONSTANTS MaxTurns, MaxEvents, MaxOwnTurns, MaxMessages, MaxQuits, Broken

VARIABLES
    globalChat,
    turns,
    logged,
    cursor,
    call,
    host,
    unsaved,
    ownTurns,
    messages,
    quits,
    heard,
    toldTwice,
    refusals

vars == <<globalChat, turns, logged, cursor, call, host, unsaved, ownTurns, messages, quits, heard,
          toldTwice, refusals>>

Mutant(name) == name \in Broken

Init ==
    /\ globalChat \in BOOLEAN
    /\ turns = <<>>
    /\ logged = 0
    /\ cursor = 0
    /\ call = "none"
    /\ host = "none"
    /\ unsaved = <<>>
    /\ ownTurns = 0
    /\ messages = 0
    /\ quits = 0
    /\ heard = {}
    /\ toldTwice = FALSE
    /\ refusals = 0

Last == Len(turns)

Indexes == 1..Last

Idle == IF Last = 0 THEN TRUE ELSE turns[Last].end # "running"

LastUpdate ==
    IF \E i \in Indexes : turns[i].by = "update"
    THEN CHOOSE i \in Indexes :
             turns[i].by = "update" /\ \A j \in Indexes : turns[j].by = "update" => j <= i
    ELSE 0

\* owedWork in apps/server/src/cutOffTurns.ts, over the Turns owedWorkOf in Transcripts.ts reads.
Unheard ==
    /\ LastUpdate # 0
    /\ \/ turns[LastUpdate].end = "undelivered" /\ ~Mutant("ForgetUndelivered")
       \/ turns[LastUpdate].end = "interrupted" /\ ~Mutant("ForgetInterrupted")

Owed == IF Unheard THEN turns[LastUpdate].events ELSE {}

AgentIsFree ==
    \/ turns[LastUpdate].end = "interrupted"
    \/ Mutant("DoNotWait")
    \/ \E i \in LastUpdate + 1..Last :
           turns[i].end # "undelivered" \/ Mutant("RefusedTurnCounts")

SendsAgain == Unheard /\ AgentIsFree

Pending == {e \in 1..logged : e > cursor}

Start(by, events) ==
    /\ turns' = Append(turns, [by |-> by, end |-> "running", events |-> events])
    /\ call' = "toHand"

End(ending) == [turns EXCEPT ![Last].end = ending]

RecordEvent ==
    /\ logged < MaxEvents
    /\ logged' = logged + 1
    /\ UNCHANGED <<globalChat, turns, cursor, call, host, unsaved, ownTurns, messages, quits, heard,
                   toldTwice, refusals>>

\* sendUpdate in apps/server/src/Updates.ts, with withLostNews.
MaySend == Idle /\ call = "none" /\ (Pending # {} \/ SendsAgain)

SendUpdate ==
    /\ MaySend
    /\ Last < MaxTurns
    /\ Start("update", Pending \cup (IF Mutant("DropOldNews") /\ Pending # {} THEN {} ELSE Owed))
    /\ cursor' = logged
    /\ UNCHANGED <<globalChat, logged, host, unsaved, ownTurns, messages, quits, heard, toldTwice,
                   refusals>>

YouWrite ==
    /\ Idle
    /\ call = "none"
    /\ messages < MaxMessages
    /\ messages' = messages + 1
    /\ Last < MaxTurns
    /\ Start("you", {})
    /\ UNCHANGED <<globalChat, logged, cursor, host, unsaved, ownTurns, quits, heard, toldTwice,
                   refusals>>

\* The harness starts a Turn by itself, which Glass learns once it saves TurnStarted.
AgentStartsTurn ==
    /\ host = "none"
    /\ ownTurns < MaxOwnTurns
    /\ ownTurns' = ownTurns + 1
    /\ host' = "own"
    /\ unsaved' = Append(unsaved, "started")
    /\ UNCHANGED <<globalChat, turns, logged, cursor, call, messages, quits, heard, toldTwice,
                   refusals>>

\* dispatch in apps/server/src/ThreadTurns.ts saves the hand-over, then calls StartTurn.
HandOver ==
    /\ call = "toHand"
    /\ call' = "going"
    /\ UNCHANGED <<globalChat, turns, logged, cursor, host, unsaved, ownTurns, messages, quits, heard,
                   toldTwice, refusals>>

\* begin in apps/server/src/agentHost/turnLoop.ts takes the Turn, or refuses it with agentBusy.
HostAnswers ==
    /\ call = "going"
    /\ IF host = "none"
       THEN /\ host' = "glass"
            /\ call' = "accepted"
            /\ toldTwice' = (toldTwice \/ turns[Last].events \cap heard # {})
            /\ heard' = heard \cup turns[Last].events
            /\ UNCHANGED refusals
       ELSE /\ call' = "busy"
            /\ refusals' = refusals + 1
            /\ UNCHANGED <<host, heard, toldTwice>>
    /\ UNCHANGED <<globalChat, turns, logged, cursor, unsaved, ownTurns, messages, quits>>

\* A Turn that was displaced meanwhile has ended, so the answer changes nothing.
ReplyArrives ==
    /\ call \in {"accepted", "busy"}
    /\ call' = "none"
    /\ turns' = IF call = "busy" /\ turns[Last].by # "own" THEN End("undelivered") ELSE turns
    /\ UNCHANGED <<globalChat, logged, cursor, host, unsaved, ownTurns, messages, quits, heard,
                   toldTwice, refusals>>

\* A Turn outlasts one StartTurn round trip and the save of its start.
HostTurnEnds ==
    /\ host # "none"
    /\ call \in {"none", "toHand"}
    /\ unsaved = <<>>
    /\ host' = "none"
    /\ unsaved' = <<"ended">>
    /\ UNCHANGED <<globalChat, turns, logged, cursor, call, ownTurns, messages, quits, heard,
                   toldTwice, refusals>>

\* writeApplied in Transcripts.ts: the agent's own Turn displaces the running one.
SaveStarted ==
    /\ unsaved # <<>>
    /\ Head(unsaved) = "started"
    /\ Last < MaxTurns
    /\ unsaved' = Tail(unsaved)
    /\ turns' = Append(IF Idle THEN turns ELSE End("undelivered"),
                       [by |-> "own", end |-> "running", events |-> {}])
    /\ call' = IF call = "toHand" THEN "none" ELSE call
    /\ UNCHANGED <<globalChat, logged, cursor, host, ownTurns, messages, quits, heard, toldTwice,
                   refusals>>

SaveEnded ==
    /\ unsaved # <<>>
    /\ Head(unsaved) = "ended"
    /\ unsaved' = Tail(unsaved)
    /\ turns' = End("finished")
    /\ UNCHANGED <<globalChat, logged, cursor, call, host, ownTurns, messages, quits, heard, toldTwice,
                   refusals>>

\* serve in ThreadTurns.ts on the next launch. An Update to the Global chat is delivered again in
\* the same Turn, and its host never outlives Glass. A Turn handed over to a host Glass lost ends
\* Cut off: the agent may have it, so an ordinary Thread waits for the user.
GlassQuits ==
    /\ quits < MaxQuits
    /\ quits' = quits + 1
    /\ \E kept \in BOOLEAN :
           LET redelivers == globalChat /\ ~Idle /\ turns[Last].by = "update"
               waiting == ~Idle /\ call = "toHand"
               hostHasIt == \/ host = "glass"
                            \/ host = "own" /\ ~Idle /\ turns[Last].by = "own"
                            \/ unsaved = <<"ended">>
           IN
           /\ kept => ~globalChat /\ (Idle \/ waiting \/ hostHasIt)
           /\ host' = IF kept THEN host ELSE "none"
           /\ unsaved' = IF kept THEN unsaved ELSE <<>>
           /\ call' = IF redelivers THEN "toHand" ELSE "none"
           /\ turns' = IF Idle \/ redelivers THEN turns
                       ELSE IF waiting THEN End("interrupted")
                       ELSE IF kept THEN turns
                       ELSE End("cutOff")
           /\ heard' = IF redelivers THEN heard \ turns[Last].events ELSE heard
    /\ UNCHANGED <<globalChat, logged, cursor, ownTurns, messages, toldTwice, refusals>>

Next ==
    \/ RecordEvent
    \/ SendUpdate
    \/ YouWrite
    \/ AgentStartsTurn
    \/ HandOver
    \/ HostAnswers
    \/ ReplyArrives
    \/ HostTurnEnds
    \/ SaveStarted
    \/ SaveEnded
    \/ GlassQuits

Spec == Init /\ [][Next]_vars

MayHaveHeard ==
    heard \cup UNION {turns[i].events : i \in {j \in Indexes : turns[j].end \in {"cutOff", "running"}}}

UndeliveredNewsIsOwed == 1..cursor \subseteq MayHaveHeard \cup Owed

ToldOnceHeard == ~toldTwice

\* Only an Event, a message, or the end of an earlier Turn of the agent's own gives Glass a reason to
\* call again.
BusyAgentLeftAlone ==
    refusals <= logged + messages + (IF ownTurns = 0 THEN 0 ELSE ownTurns - 1)

RanSince(i) == \E j \in i + 1..Last : turns[j].end \in {"finished", "cutOff"}

\* News the agent never got is sent again once the Thread is idle, unless Glass still waits for the
\* Turn the agent refused it for.
SentAgainOnceFree ==
    /\ Idle
    /\ call = "none"
    /\ LastUpdate # 0
    /\ \/ turns[LastUpdate].end = "interrupted"
       \/ turns[LastUpdate].end = "undelivered" /\ RanSince(LastUpdate)
    => MaySend
==============================================================================
