---------------------------- MODULE HostTurnStops ----------------------------
EXTENDS Naturals

CONSTANTS MaxTurns, MaxSteers, Broken

Steers == 1..MaxSteers

Turns == 1..MaxTurns

Stoppers == {"you", "host"}

VARIABLES
    phase,
    turn,
    inTurn,
    consumed,
    shown,
    returned,
    requeued,
    over,
    stops,
    pending,
    cancelling,
    carried,
    journalFull

vars == <<phase, turn, inTurn, consumed, shown, returned, requeued, over, stops, pending,
          cancelling, carried, journalFull>>

stopVars == <<stops, pending, cancelling, carried>>

Mutant(name) == name \in Broken

Init ==
    /\ phase = "idle"
    /\ turn = 0
    /\ inTurn = [s \in Steers |-> 0]
    /\ consumed = [s \in Steers |-> FALSE]
    /\ shown = [s \in Steers |-> FALSE]
    /\ returned = [s \in Steers |-> FALSE]
    /\ requeued = [s \in Steers |-> FALSE]
    /\ over = [s \in Steers |-> FALSE]
    /\ stops = [t \in Turns |-> 0]
    /\ pending = [t \in Turns |-> "none"]
    /\ cancelling = [t \in Turns |-> {}]
    /\ carried = [t \in Turns |-> {}]
    /\ journalFull = FALSE

TypeOK ==
    /\ phase \in {"idle", "running", "stopping", "exited"}
    /\ turn \in 0..MaxTurns
    /\ pending \in [Turns -> {"none"} \cup Stoppers]
    /\ cancelling \in [Turns -> SUBSET Steers]
    /\ carried \in [Turns -> SUBSET Steers]

Current(s) == inTurn[s] = turn /\ turn > 0 /\ ~over[s]

InState == {s \in Steers : Current(s) /\ ~shown[s]}

Cancellable ==
    IF Mutant("StopReturnsEverySteer") THEN InState
    ELSE {s \in InState : ~consumed[s] /\ ~returned[s]}

AgentStartsTurn ==
    /\ phase = "idle"
    /\ turn < MaxTurns
    /\ \A t \in Turns : pending[t] # "host"
    /\ phase' = "running"
    /\ turn' = turn + 1
    /\ UNCHANGED <<inTurn, consumed, shown, returned, requeued, over, stopVars, journalFull>>

YouSteer(s) ==
    /\ phase = "running"
    /\ inTurn[s] = 0
    /\ inTurn' = [inTurn EXCEPT ![s] = turn]
    /\ UNCHANGED <<phase, turn, consumed, shown, returned, requeued, over, stopVars, journalFull>>

AgentReadsSteer(s) ==
    /\ phase \in {"running", "stopping"}
    /\ Current(s)
    /\ ~consumed[s]
    /\ ~returned[s]
    /\ s \notin cancelling[turn]
    /\ consumed' = [consumed EXCEPT ![s] = TRUE]
    /\ UNCHANGED <<phase, turn, inTurn, shown, returned, requeued, over, stopVars, journalFull>>

AgentAnswersSteer(s) ==
    /\ phase \in {"running", "stopping"}
    /\ Current(s)
    /\ consumed[s]
    /\ ~shown[s]
    /\ shown' = [shown EXCEPT ![s] = TRUE]
    /\ UNCHANGED <<phase, turn, inTurn, consumed, returned, requeued, over, stopVars, journalFull>>

Stop(by) ==
    /\ phase = "running" \/ (phase = "stopping" /\ Mutant("StopWhileStopping"))
    /\ phase' = "stopping"
    /\ stops' = [stops EXCEPT ![turn] = @ + 1]
    /\ pending' = [pending EXCEPT ![turn] = by]
    /\ cancelling' = [cancelling EXCEPT ![turn] = Cancellable]
    /\ UNCHANGED <<turn, inTurn, consumed, shown, returned, requeued, over, carried>>

YouStop ==
    /\ Stop("you")
    /\ UNCHANGED journalFull

OverBudgetStop ==
    /\ journalFull
    /\ Stop("host")
    /\ UNCHANGED journalFull

Held(t) ==
    IF Mutant("ReceiptIgnoresHeld") THEN cancelling[t]
    ELSE {s \in cancelling[t] : Current(s) /\ ~shown[s]}

StopReceipt(t) ==
    /\ pending[t] # "none"
    /\ returned' = [s \in Steers |-> returned[s] \/ s \in Held(t)]
    /\ requeued' = [s \in Steers |-> requeued[s] \/ (pending[t] = "you" /\ s \in Held(t))]
    /\ carried' = [carried EXCEPT ![t] = IF pending[t] = "host" THEN Held(t) ELSE @]
    /\ pending' = [pending EXCEPT ![t] = "none"]
    /\ cancelling' = [cancelling EXCEPT ![t] = {}]
    /\ UNCHANGED <<phase, turn, inTurn, consumed, shown, over, stops, journalFull>>

JournalFills ==
    /\ ~journalFull
    /\ journalFull' = TRUE
    /\ UNCHANGED <<phase, turn, inTurn, consumed, shown, returned, requeued, over, stopVars>>

JournalDrains ==
    /\ journalFull
    /\ journalFull' = FALSE
    /\ UNCHANGED <<phase, turn, inTurn, consumed, shown, returned, requeued, over, stopVars>>

AgentEndsTurn(exits) ==
    /\ phase \in {"running", "stopping"}
    /\ phase' = IF exits THEN "exited" ELSE "idle"
    /\ LET natural == phase = "running"
           hidesStopSteers == (~natural /\ Mutant("EndHidesStopSteers"))
                              \/ (exits /\ Mutant("ExitHidesSteers"))
           ending == IF Mutant("EndDropsStopSteers") THEN {} ELSE carried[turn]
       IN /\ shown' = [s \in Steers |-> shown[s] \/ (s \in InState /\ ~returned[s] /\ ~hidesStopSteers)]
          /\ requeued' = [s \in Steers |-> requeued[s] \/ s \in ending]
    /\ over' = [s \in Steers |-> over[s] \/ (inTurn[s] = turn /\ turn > 0)]
    /\ UNCHANGED <<turn, inTurn, consumed, returned, stopVars, journalFull>>

Next ==
    \/ AgentStartsTurn
    \/ \E s \in Steers : YouSteer(s) \/ AgentReadsSteer(s) \/ AgentAnswersSteer(s)
    \/ YouStop
    \/ OverBudgetStop
    \/ \E t \in Turns : StopReceipt(t)
    \/ JournalFills
    \/ JournalDrains
    \/ \E exits \in BOOLEAN : AgentEndsTurn(exits)

Spec == Init /\ [][Next]_vars

OneStopPerTurn == \A t \in Turns : stops[t] <= 1

NoSteerTwice == \A s \in Steers : ~(shown[s] /\ requeued[s])

ReturnedSteersComeBack == \A s \in Steers : over[s] /\ returned[s] => requeued[s]

NoSteerLost == \A s \in Steers : over[s] => shown[s] \/ requeued[s]
==============================================================================
