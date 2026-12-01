---------------------------- MODULE BranchNaming ----------------------------
EXTENDS Naturals, TLC

CONSTANTS Threads, Sandboxed, MaxRestarts, Broken

VARIABLES
    naming,
    chosen,
    name,
    branch,
    head,
    hostReady,
    namer,
    renaming,
    read,
    turn,
    following,
    seen,
    restarts,
    gaveUp,
    overwrote,
    overwroteSeen

vars == <<naming, chosen, name, branch, head, hostReady, namer, renaming, read, turn, following,
          seen, restarts, gaveUp, overwrote, overwroteSeen>>

Mutant(m) == m \in Broken

Placeholder == "p"
Agent == "agent"
Names == <<"n1", "n2">>
NameSet == {Names[1], Names[2]}
Branches == NameSet \cup {Placeholder, Agent}

TypeOK ==
    /\ naming \in [Threads -> {"Naming", "Renaming", "Named"}]
    /\ chosen \in [Threads -> NameSet \cup {"none"}]
    /\ name \in [Threads -> NameSet \cup {Placeholder}]
    /\ branch \in [Threads -> Branches]
    /\ head \in [Threads -> Branches]
    /\ hostReady \in [Threads -> BOOLEAN]
    /\ namer \in [Threads -> {"suggest", "choose", "save", "host", "done"}]
    /\ renaming \in [Threads -> {"idle", "read", "answered", "failed"}]
    /\ read \in [Threads -> Branches]
    /\ turn \in [Threads -> {"none", "waiting", "running"}]
    /\ following \in [Threads -> Branches \cup {"none"}]
    /\ seen \in [Threads -> SUBSET Branches]

Init ==
    /\ naming = [t \in Threads |-> "Naming"]
    /\ chosen = [t \in Threads |-> "none"]
    /\ name = [t \in Threads |-> Placeholder]
    /\ branch = [t \in Threads |-> Placeholder]
    /\ head = [t \in Threads |-> Placeholder]
    /\ hostReady = [t \in Threads |-> t \notin Sandboxed]
    /\ namer = [t \in Threads |-> "suggest"]
    /\ renaming = [t \in Threads |-> "idle"]
    /\ read = [t \in Threads |-> Placeholder]
    /\ turn = [t \in Threads |-> "waiting"]
    /\ following = [t \in Threads |-> "none"]
    /\ seen = [t \in Threads |-> {}]
    /\ restarts = 0
    /\ gaveUp = [t \in Threads |-> FALSE]
    /\ overwrote = FALSE
    /\ overwroteSeen = FALSE

hostVars == <<head, read, overwrote, overwroteSeen>>
follow == <<following>>

Taken(t) == {name[u] : u \in Threads \ {t}} \cup {branch[u] : u \in Threads \ {t}}

FirstFree(taken) ==
    IF Names[1] \notin taken THEN Names[1]
    ELSE IF Names[2] \notin taken THEN Names[2]
    ELSE "none"

\* advance NotSuggested in threadBranchNaming.ts: the Thread keeps the branch it has.
GiveUp(t) ==
    /\ naming' = [naming EXCEPT ![t] = "Named"]
    /\ gaveUp' = [gaveUp EXCEPT ![t] = TRUE]
    /\ namer' = [namer EXCEPT ![t] = "done"]

\* name in threadBranchNaming.ts: BranchNames.suggest answers, or gives up.
NamerSuggests(t) ==
    /\ namer[t] = "suggest"
    /\ \/ /\ namer' = [namer EXCEPT ![t] = "choose"]
          /\ UNCHANGED <<naming, gaveUp>>
       \/ GiveUp(t)
    /\ UNCHANGED <<chosen, name, branch, hostReady, renaming, turn, follow, seen, restarts,
                   hostVars>>

\* advance Suggested: the first free name becomes the Thread's, and its branch is to be renamed.
Choose(t, taken) ==
    LET free == FirstFree(taken) IN
    IF free = "none"
    THEN /\ GiveUp(t)
         /\ UNCHANGED <<chosen, name>>
    ELSE /\ naming' = [naming EXCEPT ![t] = "Renaming"]
         /\ chosen' = [chosen EXCEPT ![t] = free]
         /\ name' = [name EXCEPT ![t] = free]
         /\ namer' = [namer EXCEPT ![t] = "host"]
         /\ UNCHANGED gaveUp

\* suggest under the choosing semaphore: chooseBranch in Threads.ts reads the names and branches
\* other Threads hold, then advance saves the first free one.
NamerChooses(t) ==
    /\ namer[t] = "choose"
    /\ IF Mutant("ChooseWithoutLock")
       THEN /\ seen' = [seen EXCEPT ![t] = Taken(t)]
            /\ namer' = [namer EXCEPT ![t] = "save"]
            /\ UNCHANGED <<naming, chosen, name, gaveUp>>
       ELSE /\ Choose(t, Taken(t))
            /\ UNCHANGED seen
    /\ UNCHANGED <<branch, hostReady, renaming, turn, follow, restarts, hostVars>>

NamerSavesLate(t) ==
    /\ namer[t] = "save"
    /\ Choose(t, seen[t])
    /\ UNCHANGED <<branch, hostReady, renaming, turn, follow, seen, restarts, hostVars>>

\* name after preparedHost: with no host made yet, prepareHostOf renames once it is.
NamerFinishes(t) ==
    /\ namer[t] = "host"
    /\ renaming[t] = "idle"
    /\ ~hostReady[t] \/ naming[t] # "Renaming"
    /\ namer' = [namer EXCEPT ![t] = "done"]
    /\ UNCHANGED <<naming, chosen, name, branch, hostReady, renaming, turn, follow, seen,
                   restarts, gaveUp, hostVars>>

\* rename in threadBranchNaming.ts holds the Thread's lock, from the namer or from renameOnHost in
\* prepareHostOf. Changes.useBranch on the host first reads the checked-out branch.
HostReads(t) ==
    /\ naming[t] = "Renaming"
    /\ hostReady[t]
    /\ namer[t] = "host" \/ turn[t] = "waiting"
    /\ renaming[t] = "idle"
    /\ renaming' = [renaming EXCEPT ![t] = "read"]
    /\ read' = [read EXCEPT ![t] = head[t]]
    /\ UNCHANGED <<naming, chosen, name, branch, hostReady, namer, turn, follow, seen,
                   restarts, gaveUp, head, overwrote, overwroteSeen>>

Switches(t) ==
    /\ head' = [head EXCEPT ![t] = chosen[t]]
    /\ overwrote' = (overwrote \/ head[t] = Agent)
    /\ overwroteSeen' = (overwroteSeen \/ read[t] = Agent)

\* Then, in a second git command, switches to the name if it read the placeholder, and answers
\* with the branch the folder has.
HostSwitches(t) ==
    /\ renaming[t] = "read"
    /\ renaming' = [renaming EXCEPT ![t] = "answered"]
    /\ IF read[t] = Placeholder \/ Mutant("SwitchRegardless")
       THEN /\ Switches(t)
            /\ read' = [read EXCEPT ![t] = chosen[t]]
       ELSE UNCHANGED <<head, read, overwrote, overwroteSeen>>
    /\ UNCHANGED <<naming, chosen, name, branch, hostReady, namer, turn, follow, seen,
                   restarts, gaveUp>>

\* The host reports that UseBranch failed, and CurrentBranch answers.
HostFails(t) ==
    /\ renaming[t] = "read"
    /\ renaming' = [renaming EXCEPT ![t] = "failed"]
    /\ \/ read[t] = Placeholder /\ Switches(t)
       \/ UNCHANGED <<head, overwrote, overwroteSeen>>
    /\ UNCHANGED <<naming, chosen, name, branch, hostReady, namer, read, turn, follow, seen,
                   restarts, gaveUp>>

\* UseBranch times out or loses the host, or CurrentBranch doesn't answer: naming stays Renaming. The namer logs it, or
\* renameOnPreparedHost logs it and the waiting Turn starts anyway, to retry on its next prepare.
HostUnreachable(t) ==
    /\ renaming[t] = "read"
    /\ renaming' = [renaming EXCEPT ![t] = "idle"]
    /\ \/ read[t] = Placeholder /\ Switches(t)
       \/ UNCHANGED <<head, overwrote, overwroteSeen>>
    /\ IF namer[t] = "host"
       THEN /\ namer' = [namer EXCEPT ![t] = "done"]
            /\ UNCHANGED turn
       ELSE /\ turn' = [turn EXCEPT ![t] = IF turn[t] = "waiting" THEN "running" ELSE turn[t]]
            /\ UNCHANGED namer
    /\ UNCHANGED <<naming, chosen, name, branch, hostReady, read, follow, seen, restarts,
                   gaveUp>>

\* advance CheckedOut, still under the lock: the branch the host answered with, or that
\* CurrentBranch read after a failure.
SavesRename(t) ==
    /\ renaming[t] \in {"answered", "failed"}
    /\ naming' = [naming EXCEPT ![t] = "Named"]
    /\ branch' = [branch EXCEPT ![t] =
                     CASE renaming[t] = "answered" -> read[t]
                       [] Mutant("KeepPlaceholderWhenRenameFails") -> branch[t]
                       [] OTHER -> head[t]]
    /\ renaming' = [renaming EXCEPT ![t] = "idle"]
    /\ UNCHANGED <<chosen, name, hostReady, namer, turn, follow, seen, restarts, gaveUp,
                   hostVars>>

\* hostingOf(row).prepareHost in prepareHostOf: a Sandbox is made for the waiting Turn.
PrepareHost(t) ==
    /\ turn[t] = "waiting"
    /\ ~hostReady[t]
    /\ hostReady' = [hostReady EXCEPT ![t] = TRUE]
    /\ UNCHANGED <<naming, chosen, name, branch, namer, renaming, turn, follow, seen,
                   restarts, gaveUp, hostVars>>

\* prepareHostOf returns once renameOnHost has renamed a chosen name; it doesn't wait for one.
TurnStarts(t) ==
    /\ turn[t] = "waiting"
    /\ hostReady[t]
    /\ naming[t] # "Renaming"
    /\ renaming[t] = "idle"
    /\ turn' = [turn EXCEPT ![t] = "running"]
    /\ UNCHANGED <<naming, chosen, name, branch, hostReady, namer, renaming, follow, seen,
                   restarts, gaveUp, hostVars>>

\* The agent switches branches with its own git command, at any point in its Turn.
AgentSwitches(t) ==
    /\ turn[t] = "running"
    /\ head[t] # Agent
    /\ head' = [head EXCEPT ![t] = Agent]
    /\ UNCHANGED <<naming, chosen, name, branch, hostReady, namer, renaming, read, turn, follow,
                   seen, restarts, gaveUp, overwrote, overwroteSeen>>

\* The Turn ends, and afterTurn calls followBranch in Threads.ts, which reads the host's branch
\* and saves it under the Thread's branch lock, so not while a rename holds it.
TurnEnds(t) ==
    /\ turn[t] = "running"
    /\ renaming[t] = "idle" \/ Mutant("FollowUnlocked")
    /\ turn' = [turn EXCEPT ![t] = "none"]
    /\ IF Mutant("FollowUnlocked")
       THEN /\ following' = [following EXCEPT ![t] = head[t]]
            /\ UNCHANGED branch
       ELSE /\ branch' = [branch EXCEPT ![t] = head[t]]
            /\ UNCHANGED following
    /\ UNCHANGED <<naming, chosen, name, hostReady, namer, renaming, seen, restarts, gaveUp,
                   hostVars>>

\* Without the lock, the save comes later, after anything else.
FollowSaves(t) ==
    /\ following[t] # "none"
    /\ branch' = [branch EXCEPT ![t] = following[t]]
    /\ following' = [following EXCEPT ![t] = "none"]
    /\ UNCHANGED <<naming, chosen, name, hostReady, namer, renaming, turn, seen, restarts, gaveUp,
                   hostVars>>

YouSend(t) ==
    /\ turn[t] = "none"
    /\ turn' = [turn EXCEPT ![t] = "waiting"]
    /\ UNCHANGED <<naming, chosen, name, branch, hostReady, namer, renaming, follow, seen,
                   restarts, gaveUp, hostVars>>

\* Glass restarts. branch_naming survives and resume restarts each namer from it. A Turn waiting
\* in prepareHost is interrupted; a running one carries on.
GlassRestarts ==
    /\ restarts < MaxRestarts
    /\ \A t \in Threads : following[t] = "none"
    /\ restarts' = restarts + 1
    /\ IF Mutant("NamingOnlyInMemory")
       THEN /\ naming' = [t \in Threads |-> "Named"]
            /\ namer' = [t \in Threads |-> "done"]
       ELSE /\ namer' = [t \in Threads |->
                           CASE naming[t] = "Naming" -> "suggest"
                             [] naming[t] = "Renaming" -> "host"
                             [] OTHER -> "done"]
            /\ UNCHANGED naming
    /\ renaming' = [t \in Threads |-> "idle"]
    /\ turn' = [t \in Threads |-> IF turn[t] = "waiting" THEN "none" ELSE turn[t]]
    /\ UNCHANGED <<chosen, name, branch, hostReady, follow, seen, gaveUp, hostVars>>

Next ==
    \/ \E t \in Threads :
           \/ NamerSuggests(t)
           \/ NamerChooses(t)
           \/ NamerSavesLate(t)
           \/ NamerFinishes(t)
           \/ HostReads(t)
           \/ HostSwitches(t)
           \/ HostFails(t)
           \/ HostUnreachable(t)
           \/ SavesRename(t)
           \/ PrepareHost(t)
           \/ TurnStarts(t)
           \/ AgentSwitches(t)
           \/ TurnEnds(t)
           \/ FollowSaves(t)
           \/ YouSend(t)
    \/ GlassRestarts

Fairness ==
    \A t \in Threads :
        /\ WF_vars(NamerSuggests(t))
        /\ WF_vars(NamerChooses(t))
        /\ WF_vars(NamerSavesLate(t))
        /\ WF_vars(NamerFinishes(t))
        /\ SF_vars(HostReads(t))
        /\ SF_vars(HostSwitches(t) \/ HostFails(t))
        /\ WF_vars(SavesRename(t))
        /\ WF_vars(PrepareHost(t))
        /\ WF_vars(TurnStarts(t))
        /\ WF_vars(TurnEnds(t))
        /\ WF_vars(FollowSaves(t))
        /\ WF_vars(YouSend(t))

Spec == Init /\ [][Next]_vars /\ Fairness

NeverMovesAgentsBranch == ~overwrote

KeepsTheBranchItSaw == ~overwroteSeen

UsableBranch ==
    \A t \in Threads :
        naming[t] = "Named" /\ turn[t] # "running" /\ following[t] = "none" => branch[t] = head[t]

UniqueNames ==
    \A t, u \in Threads : t # u /\ name[t] # Placeholder => name[t] # name[u]

EveryThreadNamed ==
    \A t \in Threads : <>(naming[t] = "Named" /\ (name[t] # Placeholder \/ gaveUp[t]))
==============================================================================
