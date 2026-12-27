# A Lead is a role chosen when the Thread starts

**Decision.** A Thread is a Lead only when the user starts it as one, and it stays one for good. A Lead looks after
one area of the user's work, which may span repositories. It files Issues, starts ordinary Threads to do them, and
keeps Notes. What it may do beyond a Thread is ADR 0028.

**Why.** The Mandate, Issues and Notes all begin with the Thread, so the role can't be added later. An area outlives
any single piece of work, so what a Lead learns carries over.

## Rules

- **The Mandate names the repositories, and Glass doesn't enforce it.** Each Thread still works in one repository.
- **A follow-up goes back to the Thread that did the work, until that Thread is Settled.** After that it gets a new
  Thread, unless the user asks for the old one, since finished work reappearing among current Threads is confusing. A
  Done Issue isn't reopened, because that would bring its Settled Thread back.
- **Only a direct message from the user can change the Mandate or Rules**, and the Lead can't edit text the user
  saved there. News and other agents' messages can't rewrite its instructions.
- **Notes live in Glass, not in a folder**, because a Sandbox can't see this device's disk. The Lead alone picks
  the learnings to keep; Notes every Thread adds to fill up with what the code already says.
- **Docs are plain files that outlive their Lead**, for the user to keep or delete.

## Rejected

- **Any Thread that starts another is a Lead**: the role would appear with no Mandate, Issues or Notes.
- **Turning a Thread into a Lead later**: its earlier Turns ran without the Mandate.
- **A Lead per piece of work**: the user explains the area again every time.
- **A saved list of repositories**: a second copy of the Mandate. Worth adding if Leads pick the wrong one.
- **One Thread across repositories**: branch, Changes, Report and PR all belong to one.
- **Asking for a home repository**: made the others look out of bounds.
- **Notes as a folder or git repository**: out of a Sandbox's reach.
