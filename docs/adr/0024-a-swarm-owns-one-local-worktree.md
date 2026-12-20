# A Swarm owns one local worktree

A Swarm is a shared conversation among fresh Threads. It owns the worktree in a linked
Local checkout (ADR 0008), its branch and the conversation. Each member has its own
agent, Turns, transcript and journal position (ADRs 0007 and 0016). No extra Thread
runs the conversation. Existing Threads keep their own histories and cannot be invited.

Glass records the request, roster and each future Thread id before starting work. The
same launch id identifies the same Swarm on retry. Its worktree is allocated once.
Leaving or removing one member never removes the checkout, even for the last member.
Deleting a dirty worktree requires an explicit user choice.

The first peer proposes a plan. The user and joined peers can revise the summary
and assignments. A handoff changes both owners in one version-checked edit.
Assignments survive departures and grant no exclusive access. Peers coordinate conflicting
edits and Git operations in the peer conversation. Once the user authorizes a commit,
one peer checks the staged diff and commits only the agreed changes. This is cooperative.
A separate branch per peer would require a second integration step and hide work in progress.

Peers can ask to recruit fresh agents. The initial roster is authorized at launch.
Ask me requires approval for each proposal. Fixed team blocks all additions.
Allow recruitment authorizes an exact starting harness, model and effort up to
one lifetime launch limit across generations. Unresolved defaults, other choices
and launches over the limit require approval. A manual addition or approval
authorizes one launch and never expands the starting configurations. Starters,
manual additions and removed members count. Declines and failed admissions do
not. Glass reserves before starting and reuses the Thread id on retry.

Glass joins members on Thread admission. Idle members remain available until
the user removes them. Removal cancels queued deliveries and retains assignments
and history. Recruitment never authorizes a commit or push. Both require
explicit user authorization.
Membership grants no Lead powers (ADR 0022). Swarm Threads cannot subscribe
or schedule independent wakes (ADR 0020), so a removed peer cannot resume work
through an Update. Public answers and activity updates start no Turns.
The user can send in either conversation. Peer requests target one joined member or
all other joined members at send time. Consecutive queued requests from the same peer
can share a Turn and retain individual receipts and send-time plan versions. Before
acting, each recipient checks current ownership and completion for every request.
A plan change alone cannot invalidate unrelated instructions.
Turning a Swarm off cancels pending peer deliveries, preserves the history and lets
running Turns finish. Turning it on does not restart the work.
