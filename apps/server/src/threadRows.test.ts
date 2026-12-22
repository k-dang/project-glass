import { assert, it } from "@effect/vitest"
import { FollowedRepository, localPlace, Thread } from "@glass/contracts"
import { DateTime } from "effect"
import { Named, Renaming } from "./threadBranchNaming"
import { branchesHeldBesides, type ThreadRow } from "./threadRows"

const greeter = new FollowedRepository({ owner: "glass-demo", repo: "greeter" })

const row = (
  id: string,
  fields: Pick<Thread, "name" | "branch">,
  branchNaming: ThreadRow["branchNaming"] = Named.make({}),
  repository = greeter,
): ThreadRow => ({
  thread: new Thread({
    id,
    ...fields,
    place: localPlace,
    checkout: { repository, baseBranch: "main" },
    harness: "pi",
    model: null,
    effort: null,
    permissionMode: null,
    localSkills: false,
    createdAt: DateTime.makeUnsafe(0),
    sandbox: null,
  }),
  folder: id,
  forReview: false,
  branchNaming,
  head: null,
  visited: [],
})

it("counts the name a Lead chose but hasn't renamed its branch to yet", () => {
  const choosing = row("choosing", { name: "agent/2b3c4d5e", branch: "agent/2b3c4d5e" })

  const lead = row(
    "lead",
    { name: "Greeter", branch: "agent/1a2b3c4d" },
    Renaming.make({ placeholder: "agent/1a2b3c4d", branch: "fix/greeting" }),
  )

  const elsewhere = row(
    "elsewhere",
    { name: "fix/other", branch: "fix/other" },
    Named.make({}),
    new FollowedRepository({ owner: "glass-demo", repo: "other" }),
  )

  assert.sameMembers(
    branchesHeldBesides(choosing.thread.id, greeter, [choosing, lead, elsewhere]),
    ["agent/1a2b3c4d", "fix/greeting"],
  )
})
