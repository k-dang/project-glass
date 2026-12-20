import { assert, it } from "@effect/vitest"
import { SwarmMember, TextFile, listValues, threadLists } from "@glass/contracts"
import { DateTime, Effect } from "effect"
import { randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { gitIn } from "../test/gitRepositories"
import { peer, swarmFixture } from "../test/swarmFixture"
import { callsFrom, decodeCall, glassCall, settled } from "../test/threadsFixture"
import { until } from "../test/until"

it.live(
  "runs four fresh Threads in one worktree and keeps their shared changes until explicit removal",
  () =>
    Effect.gen(function* () {
      const f = yield* swarmFixture

      const {
        client,
        folder,
        input: { id },
      } = f

      const swarm = yield* client.StartSwarm({ ...f.input, peers: [peer, peer, peer, peer] })
      assert.deepStrictEqual(
        swarm.members.map((m) => m.state),
        Array(4).fill("joined"),
      )
      const ids = swarm.members.map((m) => m.threadId)
      assert.equal(new Set(ids).size, 4)
      const initial = yield* f.threads
      assert.sameMembers(
        initial.filter((t) => t.swarmId === id).map((t) => t.id),
        ids,
      )
      const turns = yield* Effect.forEach(ids, (threadId) => f.transcript(threadId, settled(1)))
      assert.equal(new Set(turns.map(([turn]) => turn!.id)).size, 4)
      assert.equal(
        gitIn(f.clone.checkout, "worktree", "list", "--porcelain").split("\n\n").length,
        2,
      )

      yield* Effect.promise(() => writeFile(join(folder, "notes.txt"), "in progress"))
      gitIn(folder, "branch", "-m", "shared-branch")
      const first = swarm.members[0].threadId
      yield* f.send(first, "Read the notes")
      yield* f.transcript(first, settled(2))
      yield* until(
        client.WatchThreads().pipe(threadLists),
        (rows) => rows.length === 4 && rows.every((t) => t.branch === "shared-branch"),
      )
      yield* client.RemoveThread({ threadId: first })

      const restarted = yield* f.restart
      const retried = yield* restarted.RetrySwarm({ id })
      assert.equal(retried.members[0].state, "left")

      for (const threadId of ids.slice(1)) {
        const file = yield* restarted.GetThreadFile({ threadId, path: "notes.txt" })
        assert.deepStrictEqual(file, TextFile.make({ text: "in progress" }))
        yield* f.transcript(threadId, settled(1), restarted)
      }

      const after = yield* until(restarted.WatchThreads().pipe(threadLists))
      assert.isTrue(after.every((thread) => thread.branch === "shared-branch"))
      yield* restarted.SetSwarmOn({ id, on: false })

      const refusal = yield* restarted
        .RemoveSwarm({ id, discardUncommitted: false })
        .pipe(Effect.flip)

      assert.include(refusal.message, "uncommitted")
      assert.isTrue(existsSync(join(folder, "notes.txt")))
      yield* restarted.RemoveSwarm({ id, discardUncommitted: true })
      assert.isFalse(existsSync(folder))
      assert.isEmpty(yield* until(restarted.WatchSwarms()))
      assert.isEmpty(yield* until(restarted.WatchThreads().pipe(threadLists)))
    }),
)

it.live("retries a manual addition with the same reservation after restoring the worktree", () =>
  Effect.gen(function* () {
    const f = yield* swarmFixture
    const { members, id } = yield* f.client.StartSwarm({ ...f.input, peers: [peer] })
    yield* f.transcript(members[0].threadId, settled(1))
    const input = { id, requestId: randomUUID(), ...peer, purpose: "Review the fix" }
    const elsewhere = join(f.home, "moved")
    gitIn(f.clone.checkout, "worktree", "move", f.folder, elsewhere)
    const error = yield* f.client.AddSwarmMember(input).pipe(Effect.flip)
    assert.include(error.message, "missing")
    const [blocked] = yield* until(f.client.WatchSwarms())
    const reserved = blocked!.members[1]!
    assert.equal(reserved.state, "failed")
    gitIn(f.clone.checkout, "worktree", "move", elsewhere, f.folder)
    const retried = yield* f.client.AddSwarmMember(input)
    assert.equal(retried.members[1]?.state, "joined")
    assert.equal(retried.members[1]?.threadId, reserved.threadId)
    yield* f.transcript(reserved.threadId, settled(1))
    assert.deepStrictEqual(yield* f.client.AddSwarmMember(input), retried)
    assert.lengthOf(yield* f.threads, 2)
  }),
)

it.live("keeps an approved recruitment retryable if the shared worktree is unavailable", () =>
  Effect.gen(function* () {
    const f = yield* swarmFixture
    const { members, id } = yield* f.client.StartSwarm({ ...f.input, peers: [peer] })
    const first = members[0].threadId
    yield* f.transcript(first, settled(1))
    const propose = callsFrom(f, first)

    const { threadId } = decodeCall(SwarmMember)(
      yield* propose(glassCall("swarm_recruit", { ...peer, purpose: "Check repeated reconnects" })),
    )

    const elsewhere = join(f.home, "moved")
    gitIn(f.clone.checkout, "worktree", "move", f.folder, elsewhere)

    const error = yield* f.client
      .ReviewSwarmRecruit({ id, threadId, approve: true })
      .pipe(Effect.flip)

    assert.include(error.message, "missing")
    const [blocked] = yield* until(f.client.WatchSwarms())
    assert.equal(blocked?.members[1]?.state, "failed")
    assert.equal(blocked?.members[1]?.problem, error.message)
    gitIn(f.clone.checkout, "worktree", "move", elsewhere, f.folder)
    const retried = yield* f.client.RetrySwarm({ id })
    assert.equal(retried.members[1]?.state, "joined")
    assert.equal(retried.members[1]?.threadId, threadId)
    const [turn] = yield* f.transcript(threadId, settled(1))
    assert.lengthOf(yield* f.threads, 2)
    yield* f.client.RemoveSwarmMember({ id, threadId: first })
    yield* f.client.SetSwarmOn({ id, on: false })
    const database = new DatabaseSync(join(f.home, ".project-glass", "glass.db"))

    try {
      database
        .prepare(
          `UPDATE swarm SET record=json_set(record,'$.members[1].state','invited') WHERE id=?`,
        )
        .run(id)
    } finally {
      database.close()
    }

    const restarted = yield* f.restart
    const [restored] = yield* until(restarted.WatchSwarms())
    assert.deepStrictEqual(
      restored?.members.map((m) => m.state),
      ["left", "joined"],
    )
    assert.isFalse(restored?.on)
    assert.equal((yield* f.transcript(threadId, settled(1), restarted))[0]?.id, turn?.id)
  }),
)

it.live(
  "retries only failed admissions and reuses the worktree and the first Turn after an interrupted launch",
  () =>
    Effect.gen(function* () {
      const f = yield* swarmFixture
      const database = new DatabaseSync(join(f.home, ".project-glass", "glass.db"))

      try {
        database.exec(`CREATE TRIGGER refuse_second BEFORE INSERT ON thread
        WHEN NEW.name LIKE '% 2' BEGIN SELECT RAISE(FAIL, 'refused'); END`)
        const partial = yield* f.client.StartSwarm(f.input)
        assert.deepStrictEqual(
          partial.members.map((m) => m.state),
          ["joined", "failed"],
        )
        assert.isString(partial.members[1]!.problem)
        const [first] = yield* f.transcript(partial.members[0].threadId, settled(1))
        database.exec("DROP TRIGGER refuse_second")
        database
          .prepare(
            `UPDATE swarm SET record = json_set(record, '$.members[0].state', 'invited') WHERE id = ?`,
          )
          .run(f.input.id)

        gitIn(f.folder, "branch", "-m", "renamed")
        f.github.seedPullRequest({
          owner: f.input.repository.owner,
          repo: f.input.repository.repo,
          state: "MERGED",
          base: { sha: "b0", files: {} },
          head: { sha: "h1", files: {} },
          number: 7,
          headBranch: "renamed",
          createdAt: DateTime.formatIso(partial.createdAt),
        })
        const restarted = yield* f.restart
        yield* restarted.FollowRepository({ input: "glass-demo/greeter" })
        const retried = yield* restarted.StartSwarm(f.input)
        assert.deepStrictEqual(
          retried.members.map((m) => m.state),
          ["joined", "joined"],
        )
        assert.deepStrictEqual(
          retried.members.map((m) => m.threadId),
          partial.members.map((m) => m.threadId),
        )
        assert.equal(
          (yield* f.transcript(retried.members[0].threadId, settled(1), restarted))[0]?.id,
          first?.id,
        )
        yield* f.transcript(retried.members[1]!.threadId, settled(1), restarted)
        yield* restarted.RemoveThread({ threadId: retried.members[0].threadId })
        yield* restarted.ListPullRequests()

        const prs = yield* until(
          restarted.WatchThreadPullRequests().pipe(listValues),
          (all) => all.length === 1 && all[0]?.threadId === retried.members[1]!.threadId,
        )

        assert.equal(prs[0]?.ref.number, 7)
        assert.equal(
          gitIn(f.clone.checkout, "worktree", "list", "--porcelain").split("\n\n").length,
          2,
        )
      } finally {
        database.close()
      }
    }),
)

it.live("shares one automatic allowance across generations, concurrent calls and removal", () =>
  Effect.gen(function* () {
    const f = yield* swarmFixture
    const config = { ...peer, model: "scripted" }

    const { id, members } = yield* f.client.StartSwarm({
      ...f.input,
      peers: [config],
      recruitment: { limit: 3 },
    })

    const first = members[0].threadId
    yield* f.transcript(first, settled(1))
    const a = callsFrom(f, first)
    const request = (purpose: string) => glassCall("swarm_recruit", { ...config, purpose })
    const decode = decodeCall(SwarmMember)
    const unknown = decode(yield* a(recruitDefault("Review")))
    assert.equal(unknown.state, "proposed")
    yield* f.client.ReviewSwarmRecruit({ id, threadId: unknown.threadId, approve: false })

    const different = glassCall("swarm_recruit", {
      ...config,
      harness: "codex",
      purpose: "Cross-check",
    })

    const exception = decode(yield* a(different))
    assert.equal(exception.state, "proposed")
    yield* f.client.ReviewSwarmRecruit({ id, threadId: exception.threadId, approve: false })
    const child = decode(yield* a(request("Test")))
    assert.equal(child.state, "joined")
    yield* f.transcript(child.threadId, settled(1))
    const b = callsFrom(f, child.threadId)

    const race = yield* Effect.all([a(request("Document")), b(request("Verify"))], {
      concurrency: 2,
    })

    const results = race.map(decode)
    assert.deepStrictEqual(results.map((m) => m.state).toSorted(), ["joined", "proposed"])
    const joined = results.find((m) => m.state === "joined")!
    yield* f.client.RemoveSwarmMember({ id, threadId: joined.threadId })
    assert.equal(decode(yield* b(request("Check recovery"))).state, "proposed")
    const input = { id, requestId: randomUUID(), ...peer, purpose: "Check the result" }
    const manual = yield* f.client.AddSwarmMember(input)
    assert.equal(manual.members.at(-1)?.state, "joined")
    assert.deepStrictEqual(yield* f.client.AddSwarmMember(input), manual)
    assert.lengthOf(yield* f.threads, 4)
    yield* f.client.SetSwarmOn({ id, on: false })
    assert.isTrue(
      yield* Effect.isFailure(f.client.AddSwarmMember({ ...input, requestId: randomUUID() })),
    )
    assert.isTrue(
      yield* Effect.isFailure(
        f.client.ReviewSwarmRecruit({
          id,
          threadId: results.find((m) => m.state === "proposed")!.threadId,
          approve: true,
        }),
      ),
    )
  }),
)

const recruitDefault = (purpose: string) => glassCall("swarm_recruit", { ...peer, purpose })

it.live("a fixed team refuses manual and peer additions", () =>
  Effect.gen(function* () {
    const f = yield* swarmFixture

    const { id, members } = yield* f.client.StartSwarm({
      ...f.input,
      peers: [peer],
      recruitment: "fixed",
    })

    yield* f.transcript(members[0].threadId, settled(1))
    const call = yield* callsFrom(f, members[0].threadId)(recruitDefault("Check"))
    assert.equal(call.status, "failed")
    assert.include(call.text, "fixed team")
    assert.isTrue(
      yield* Effect.isFailure(
        f.client.AddSwarmMember({ id, requestId: randomUUID(), ...peer, purpose: "Check" }),
      ),
    )
    assert.lengthOf(yield* f.threads, 1)
  }),
)

it.live("rechecks a failed automatic reservation after another launch takes its slot", () =>
  Effect.gen(function* () {
    const f = yield* swarmFixture
    const config = { ...peer, model: "scripted" }

    const { id, members } = yield* f.client.StartSwarm({
      ...f.input,
      peers: [config],
      recruitment: { limit: 3 },
    })

    const first = members[0].threadId
    yield* f.transcript(first, settled(1))
    const a = callsFrom(f, first)

    const request = (purpose: string, harness: SwarmMember["harness"] = "pi") =>
      glassCall("swarm_recruit", { ...config, harness, purpose })

    const decode = decodeCall(SwarmMember)
    const exception = decode(yield* a(request("Review", "codex")))
    yield* f.client.ReviewSwarmRecruit({ id, threadId: exception.threadId, approve: true })
    assert.equal(decode(yield* a(request("Another review", "codex"))).state, "proposed")
    const db = new DatabaseSync(join(f.home, ".project-glass", "glass.db"))

    try {
      db.exec(
        "CREATE TRIGGER refuse_agent BEFORE INSERT ON thread BEGIN SELECT RAISE(FAIL, 'refused'); END",
      )
      const failed = decode(yield* a(request("Check")))
      assert.equal(failed.state, "failed")
      db.exec("DROP TRIGGER refuse_agent")
      const replacement = decode(yield* a(request("Verify")))
      assert.equal(replacement.state, "joined")
      const retried = yield* f.client.RetrySwarm({ id })
      assert.equal(retried.members.find((m) => m.threadId === failed.threadId)?.state, "proposed")
      assert.lengthOf(yield* f.threads, 3)
    } finally {
      db.close()
    }
  }),
)
