--------------------------- MODULE AgentReviewJob ---------------------------
EXTENDS Naturals, FiniteSets

CONSTANTS MaxAttempts, Broken

Attempts == 1..MaxAttempts
NoAttempt == 0
Active == {"waiting", "running"}
Statuses == {"idle", "waiting", "running", "finished", "done", "failed", "cancelled", "interrupted"}
Steps == {"none", "slot", "copy", "create", "follow", "save"}
Endings == {"none", "finished", "failed", "cancelled", "interrupted"}

VARIABLES
    up,
    life,
    background,
    output,
    fiber,
    step,
    attempts,
    threads,
    folders,
    doomed,
    queued,
    enabled,
    pendingStart,
    ended

vars == <<up, life, background, output, fiber, step, attempts, threads, folders,
          doomed, queued, enabled, pendingStart, ended>>

Mutant(name) == name \in Broken

Kept == IF output = NoAttempt THEN {} ELSE {output}

Reported ==
    IF Mutant("ReportsSavedReview")
    THEN IF life \in Active THEN "running"
         ELSE IF output # NoAttempt THEN "finished" ELSE "failed"
    ELSE CASE life \in Active -> "running"
           [] life \in {"finished", "done"} -> "finished"
           [] life = "cancelled" -> "cancelled"
           [] OTHER -> "failed"

Init ==
    /\ up = TRUE
    /\ life = "idle"
    /\ background = FALSE
    /\ output = NoAttempt
    /\ fiber = NoAttempt
    /\ step = "none"
    /\ attempts = 0
    /\ threads = {}
    /\ folders = {}
    /\ doomed = {}
    /\ queued = FALSE
    /\ enabled = TRUE
    /\ pendingStart = FALSE
    /\ ended = "none"

CanStart == attempts < MaxAttempts

StopFiber ==
    /\ threads' = threads \ {fiber}
    /\ folders' = folders \ {fiber}
    /\ fiber' = NoAttempt
    /\ step' = "none"

YouStart ==
    /\ up
    /\ CanStart
    /\ LET n == attempts + 1 IN
       /\ attempts' = n
       /\ life' = "running"
       /\ background' = FALSE
       /\ fiber' = n
       /\ step' = "copy"
       /\ ended' = "none"
       /\ threads' = (threads \ {fiber})
                     \ (IF Mutant("StartRemovesSavedThread") THEN Kept ELSE {})
       /\ folders' = folders \ {fiber}
    /\ UNCHANGED <<up, output, doomed, queued, enabled, pendingStart>>

QueueStarts ==
    IF /\ enabled
       /\ output = NoAttempt
       /\ life \notin Active
       /\ CanStart
    THEN LET n == attempts + 1 IN
         /\ attempts' = n
         /\ life' = "waiting"
         /\ background' = TRUE
         /\ fiber' = n
         /\ step' = "slot"
         /\ ended' = "none"
    ELSE UNCHANGED <<attempts, life, background, fiber, step, ended>>

QueueAdd ==
    /\ up
    /\ ~queued
    /\ queued' = TRUE
    /\ IF Mutant("NoQueueLock")
       THEN /\ pendingStart' = TRUE
            /\ UNCHANGED <<attempts, life, background, fiber, step, ended>>
       ELSE /\ QueueStarts
            /\ UNCHANGED pendingStart
    /\ UNCHANGED <<up, output, threads, folders, doomed, enabled>>

QueueStartsLate ==
    /\ up
    /\ pendingStart
    /\ pendingStart' = FALSE
    /\ QueueStarts
    /\ UNCHANGED <<up, output, threads, folders, doomed, queued, enabled>>

Cancel(onlyBackground) ==
    IF \/ (life = "waiting" /\ ~(onlyBackground /\ Mutant("TurnOffSkipsWaiting")))
       \/ (life = "running" /\ (background \/ ~onlyBackground))
    THEN /\ life' = "cancelled"
         /\ ended' = "cancelled"
         /\ StopFiber
    ELSE UNCHANGED <<life, ended, threads, folders, fiber, step>>

YouCancel ==
    /\ up
    /\ Cancel(FALSE)
    /\ UNCHANGED <<up, background, output, attempts, doomed, queued, enabled, pendingStart>>

QueueRemove ==
    /\ up
    /\ queued
    /\ queued' = FALSE
    /\ Cancel(FALSE)
    /\ UNCHANGED <<up, background, output, attempts, doomed, enabled, pendingStart>>

TurnOff ==
    /\ up
    /\ enabled
    /\ enabled' = FALSE
    /\ Cancel(TRUE)
    /\ UNCHANGED <<up, background, output, attempts, doomed, queued, pendingStart>>

TurnOn ==
    /\ up
    /\ ~enabled
    /\ enabled' = TRUE
    /\ UNCHANGED <<up, life, background, output, fiber, step, attempts, threads, folders,
                   doomed, queued, pendingStart, ended>>

FiberStep(from, to) ==
    /\ up
    /\ fiber # NoAttempt
    /\ step = from
    /\ step' = to

TakeSlot ==
    /\ FiberStep("slot", "copy")
    /\ life = "waiting"
    /\ life' = "running"
    /\ UNCHANGED <<up, background, output, fiber, attempts, threads, folders, doomed, queued,
                   enabled, pendingStart, ended>>

Copy ==
    /\ FiberStep("copy", "create")
    /\ folders' = folders \cup {fiber}
    /\ UNCHANGED <<up, life, background, output, fiber, attempts, threads, doomed, queued,
                   enabled, pendingStart, ended>>

CreateThread ==
    /\ FiberStep("create", "follow")
    /\ threads' = threads \cup {fiber}
    /\ UNCHANGED <<up, life, background, output, fiber, attempts, folders, doomed, queued,
                   enabled, pendingStart, ended>>

AgentAnswers ==
    /\ FiberStep("follow", "save")
    /\ folders' = folders \ {fiber}
    /\ UNCHANGED <<up, life, background, output, fiber, attempts, threads, doomed, queued,
                   enabled, pendingStart, ended>>

Commit ==
    /\ up
    /\ fiber # NoAttempt
    /\ step = "save"
    /\ output' = fiber
    /\ life' = "finished"
    /\ ended' = "finished"
    /\ doomed' = doomed \cup Kept
    /\ fiber' = NoAttempt
    /\ step' = "none"
    /\ UNCHANGED <<up, background, attempts, threads, folders, queued, enabled, pendingStart>>

Fail ==
    /\ up
    /\ fiber # NoAttempt
    /\ step \in {"copy", "create", "follow", "save"}
    /\ life' = "failed"
    /\ ended' = "failed"
    /\ StopFiber
    /\ UNCHANGED <<up, background, output, attempts, doomed, queued, enabled, pendingStart>>

RemoveReplaced ==
    /\ up
    /\ \E d \in doomed :
        /\ doomed' = doomed \ {d}
        /\ threads' = threads \ {d}
        /\ folders' = folders \ {d}
    /\ UNCHANGED <<up, life, background, output, fiber, step, attempts, queued, enabled,
                   pendingStart, ended>>

MarkDone ==
    /\ up
    /\ life = "finished"
    /\ life' = "done"
    /\ UNCHANGED <<up, background, output, fiber, step, attempts, threads, folders, doomed,
                   queued, enabled, pendingStart, ended>>

Quit(graceful) ==
    /\ up
    /\ up' = FALSE
    /\ ended' = IF life \in Active THEN "interrupted" ELSE ended
    /\ fiber' = NoAttempt
    /\ step' = "none"
    /\ pendingStart' = FALSE
    /\ threads' = IF graceful THEN threads \ {fiber} ELSE threads
    /\ folders' = IF graceful THEN folders \ {fiber} ELSE folders
    /\ UNCHANGED <<life, background, output, attempts, doomed, queued, enabled>>

Restart ==
    /\ ~up
    /\ up' = TRUE
    /\ life' = IF life \in Active /\ ~Mutant("LoadKeepsActive") THEN "interrupted" ELSE life
    /\ threads' = threads \cap Kept
    /\ folders' = IF Mutant("SweepSkipsCheckouts") THEN folders ELSE folders \cap Kept
    /\ doomed' = {}
    /\ UNCHANGED <<background, output, fiber, step, attempts, queued, enabled, pendingStart,
                   ended>>

Next ==
    \/ YouStart
    \/ QueueAdd
    \/ QueueStartsLate
    \/ YouCancel
    \/ QueueRemove
    \/ TurnOff
    \/ TurnOn
    \/ TakeSlot
    \/ Copy
    \/ CreateThread
    \/ AgentAnswers
    \/ Commit
    \/ Fail
    \/ RemoveReplaced
    \/ MarkDone
    \/ Quit(TRUE)
    \/ Quit(FALSE)
    \/ Restart

Spec == Init /\ [][Next]_vars

TypeOK ==
    /\ up \in BOOLEAN
    /\ life \in Statuses
    /\ background \in BOOLEAN
    /\ output \in Attempts \cup {NoAttempt}
    /\ fiber \in Attempts \cup {NoAttempt}
    /\ step \in Steps
    /\ attempts \in 0..MaxAttempts
    /\ threads \subseteq Attempts
    /\ folders \subseteq Attempts
    /\ doomed \subseteq Attempts
    /\ queued \in BOOLEAN
    /\ enabled \in BOOLEAN
    /\ pendingStart \in BOOLEAN
    /\ ended \in Endings

ReportsHowItEnded ==
    up =>
        /\ Reported = "finished" => ended = "finished"
        /\ Reported = "cancelled" => ended = "cancelled"

NoActiveJobWithoutWork ==
    up /\ life \in Active => fiber # NoAttempt

BackgroundOnlyForQueued ==
    up /\ (life = "waiting" \/ (life = "running" /\ background)) => queued /\ enabled

ReviewKeepsItsThread ==
    output # NoAttempt => output \in threads

NoStrayThreadsOrCheckouts ==
    up =>
        /\ threads \subseteq Kept \cup {fiber} \cup doomed
        /\ folders \subseteq Kept \cup {fiber} \cup doomed
=============================================================================
