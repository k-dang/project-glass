import { assert, it } from "@effect/vitest"
import {
  AddToMergeQueue,
  FollowedRepository,
  ThreadStarted,
  isLocalFolder,
  LineNote,
  LocalFolder,
  type NewThread,
  Merge,
  MergeWhenReady,
  PullRequestMerged,
  PullRequestOpen,
  SandboxPlace,
  TextPatch,
  type Thread,
  type ThreadPlace,
  localPlace,
  toDoMention,
  threadLists,
  TurnDone,
  TurnEnded,
  type TurnEnding,
  listValues,
} from "@glass/contracts"
import {
  DateTime,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Predicate,
  Ref,
  Schema,
  Stream,
} from "effect"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { mkdir, rename, rm, symlink, writeFile } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"
import {
  callsFrom,
  createdBy,
  thisDevice,
  glassCall,
  threadsFixture,
  threadsWithGit,
  threadsFixtureWith,
  holding,
  repository,
  scriptedHost,
  settled,
} from "../test/threadsFixture"
import { noneSettled, SqlStepGate, threadServicesFixture } from "../test/threadServicesFixture"
import { AgentRunners } from "./agentRunners"
import { placeholderBranch, type ThreadNameAnswer } from "./ThreadNames"
import { fakeAgentRunners } from "../test/fakeAgentRunners"
import { type FakePullRequest, VIEWER } from "../test/fakePullRequest"
import { gitIn } from "../test/gitRepositories"
import { isolatedHome } from "../test/harness"
import { pullRequestFor } from "../test/threadWithPullRequest"
import { settledWhen, watchSettledIds, watchWorkingIds } from "../test/standings"
import { moveBranch } from "../test/syntheticCheckout"
import { eventually } from "../test/eventually"
import {
  greeterPullRequest,
  pressMerge,
  threadWithPullRequest,
} from "../test/threadWithPullRequest"
import { eventsTool, minutesFromNow, subscribe } from "../test/pullRequestUpdates"
import { until } from "../test/until"

const committed = (folder: string) => {
  gitIn(folder, "init", "--quiet", "--initial-branch=trunk")
  gitIn(folder, "commit", "--quiet", "--allow-empty", "--no-gpg-sign", "-m", "Start")
}

const startAt = (
  f: Effect.Success<typeof threadsFixture>,
  checkout: NewThread["checkout"],
  place: ThreadPlace = localPlace,
) =>
  f.client.CreateThread({
    checkout,
    message: "Say hello",
    images: [],
    permissionMode: null,
    place,
    localSkills: false,
    harness: "pi",
    model: null,
    effort: null,
  })

const linkRepository = Effect.fnUntraced(function* (
  f: Effect.Success<typeof threadsFixture>,
  path: string,
) {
  const { repository: linked } = yield* f.client.LinkLocalCheckout({ path })

  return isLocalFolder(linked) ? yield* Effect.die("Linked as a folder without git") : linked
})

it.live("starts a Thread from a local branch of a repository without a remote", () =>
  Effect.gen(function* () {
    const f = yield* threadsWithGit
    const folder = join(yield* isolatedHome, "notes")
    yield* Effect.promise(() => mkdir(folder))
    committed(folder)

    const local = yield* linkRepository(f, folder)

    const at = { place: localPlace, repository: local }
    assert.equal(yield* f.client.GetNewThreadDefaultBranch(at), "trunk")

    const thread = yield* startAt(f, { repository: local, baseBranch: "trunk" })
    yield* f.transcript(thread.id, settled(1))

    assert.equal(gitIn(folder, "branch", "--show-current"), "trunk")
    const worktrees = gitIn(folder, "worktree", "list", "--porcelain")
    const worktree = /^worktree (.*_local.*)$/m.exec(worktrees)?.[1]
    assert.isDefined(worktree)
    yield* Effect.promise(() => writeFile(join(worktree, "todo.txt"), "one\n"))

    const { files } = yield* f.client.GetThreadChanges({ threadId: thread.id })
    assert.deepStrictEqual(
      files.map(({ path }) => path),
      ["todo.txt"],
    )

    const restarted = yield* f.restart
    const [kept] = yield* until(restarted.WatchThreads().pipe(threadLists))
    assert.deepStrictEqual(kept?.checkout, { repository: local, baseBranch: "trunk" })
  }),
)

it.live("fetches the base branch from a remote that isn't on GitHub", () =>
  Effect.gen(function* () {
    const f = yield* threadsWithGit
    const home = yield* isolatedHome
    const upstream = join(home, "upstream")
    yield* Effect.promise(() => mkdir(upstream))
    committed(upstream)
    gitIn(upstream, "switch", "--quiet", "-c", "feat/x")
    gitIn(home, "clone", "--quiet", upstream, "copy")
    gitIn(upstream, "commit", "--quiet", "--allow-empty", "--no-gpg-sign", "-m", "Later")

    const copy = join(home, "copy")
    const local = yield* linkRepository(f, copy)
    const thread = yield* startAt(f, { repository: local, baseBranch: "feat/x" })

    assert.equal(
      gitIn(copy, "rev-parse", `refs/heads/${thread.branch}`),
      gitIn(upstream, "rev-parse", "HEAD"),
    )
    assert.equal(
      gitIn(copy, "rev-parse", "refs/remotes/origin/feat/x"),
      gitIn(upstream, "rev-parse", "HEAD"),
    )
  }),
)

it.live("refuses a base branch that git would read as a refspec or an option", () =>
  Effect.gen(function* () {
    const f = yield* threadsWithGit
    const { checkout } = f.clone
    yield* f.client.LinkLocalCheckout({ path: checkout })
    gitIn(checkout, "commit", "--quiet", "--allow-empty", "--no-gpg-sign", "-m", "Unpushed")
    gitIn(checkout, "branch", "keep")
    const refs = () => gitIn(checkout, "for-each-ref")
    const before = refs()

    const refused = yield* Effect.forEach(
      ["+refs/heads/develop:refs/heads/keep", "develop:planted", "--prune", "-q", "feat/*", ""],
      (baseBranch) => startAt(f, { repository, baseBranch }).pipe(Effect.flip),
    )

    assert.equal(refs(), before)

    for (const { message } of refused) assert.include(message, "isn't a branch name")

    const inSandbox = yield* startAt(
      f,
      { repository, baseBranch: "--prune" },
      SandboxPlace.make({ providerId: "fake" }),
    ).pipe(Effect.flip)

    assert.include(inSandbox.message, "isn't a branch name")
  }),
)

it.live("works directly in a folder without git, and leaves it alone once removed", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixtureWith({
      git: true,
      agentRunners: fakeAgentRunners(() => greetingName),
    })

    const folder = join(yield* isolatedHome, "notes")
    yield* Effect.promise(() => mkdir(join(folder, "ideas"), { recursive: true }))
    yield* Effect.promise(() => writeFile(join(folder, "ideas", "boat.md"), "A boat"))

    const linked = yield* f.client.LinkLocalCheckout({ path: folder })
    const usersFolder = new LocalFolder({ path: folder })
    assert.deepStrictEqual(linked.repository, usersFolder)

    const beforeStart = yield* f.client.SearchNewThreadFiles({
      place: localPlace,
      from: usersFolder,
      query: "boat",
    })

    assert.deepStrictEqual(beforeStart, ["ideas/boat.md"])

    const thread = yield* startAt(f, usersFolder)
    assert.deepStrictEqual(
      [thread.checkout, thread.branch, thread.usersFolder],
      [null, null, usersFolder],
    )
    yield* f.transcript(thread.id, settled(1))

    yield* until(
      f.client.WatchThreads().pipe(threadLists),
      (threads) => threads[0]?.name === greetingName.title,
    )

    assert.deepStrictEqual(
      yield* f.client.SearchThreadFiles({ threadId: thread.id, query: "boat" }),
      ["ideas/boat.md"],
    )

    yield* f.client.SettleThread({ threadId: thread.id })
    const removed = yield* f.client.RemoveSettledThreads({ threadIds: [thread.id], force: false })
    assert.deepStrictEqual(removed.removed, [thread.id])

    const forced = yield* startAt(f, usersFolder)
    yield* f.transcript(forced.id, settled(1))
    const restarted = yield* f.restart
    yield* restarted.RemoveThread({ threadId: forced.id })

    assert.deepStrictEqual(readdirSync(folder, { recursive: true }), [
      "ideas",
      join("ideas", "boat.md"),
    ])
    assert.equal(readFileSync(join(folder, "ideas", "boat.md"), "utf8"), "A boat")
  }),
)

it.live("runs a Thread without a repository in a folder of its own, kept once removed", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    const thread = yield* startAt(f, null)
    const folder = join(f.home, ".project-glass", "threads", thread.id)

    assert.deepStrictEqual(
      [thread.name, thread.checkout, thread.branch, thread.usersFolder],
      ["New Thread", null, null, null],
    )
    yield* f.transcript(thread.id, settled(1))
    assert.deepStrictEqual(readdirSync(folder), [])

    yield* Effect.promise(() => writeFile(join(folder, "boat.md"), "A boat"))
    assert.deepStrictEqual(
      yield* f.client.SearchThreadFiles({ threadId: thread.id, query: "boat" }),
      ["boat.md"],
    )

    yield* f.client.SettleThread({ threadId: thread.id })
    const removed = yield* f.client.RemoveSettledThreads({ threadIds: [thread.id], force: false })
    assert.deepStrictEqual([removed.removed, removed.kept], [[thread.id], []])
    assert.deepStrictEqual(yield* f.threads, [])
    assert.equal(readFileSync(join(folder, "boat.md"), "utf8"), "A boat")
  }),
)

it.live("won't work directly in a folder that became a git repository", () =>
  Effect.gen(function* () {
    const f = yield* threadsWithGit
    const folder = join(yield* isolatedHome, "notes")
    yield* Effect.promise(() => mkdir(folder))
    yield* f.client.LinkLocalCheckout({ path: folder })
    committed(folder)

    const refused = yield* startAt(f, new LocalFolder({ path: folder })).pipe(Effect.flip)
    assert.equal(refused._tag, "InvalidLocalCheckout")
  }),
)

it.live("links a clone as the Local checkout of the GitHub repository it names, and keeps it", () =>
  Effect.gen(function* () {
    const f = yield* threadsWithGit
    const elsewhere = yield* isolatedHome
    const unpublished = join(elsewhere, "unpublished")
    gitIn(elsewhere, "init", "--quiet", unpublished)

    for (const path of [join(elsewhere, "missing"), unpublished]) {
      const refused = yield* f.client.LinkLocalCheckout({ path }).pipe(Effect.flip)
      assert.equal(refused._tag, "InvalidLocalCheckout")
    }

    const another = new FollowedRepository({ owner: "glass-demo", repo: "another" })

    const mismatched = yield* f.client
      .LinkLocalCheckout({ path: f.clone.checkout, repository: another })
      .pipe(Effect.flip)

    assert.equal(mismatched._tag, "InvalidLocalCheckout")
    assert.deepStrictEqual(yield* f.client.ListLocalCheckouts(), [])

    yield* Effect.promise(() => mkdir(join(f.clone.checkout, "src")))

    const linked = yield* f.client.LinkLocalCheckout({
      path: join(f.clone.checkout, "src"),
      repository,
    })

    assert.deepStrictEqual(linked.repository, repository)
    assert.equal(linked.path, resolve(gitIn(f.clone.checkout, "rev-parse", "--show-toplevel")))

    const restarted = yield* f.restart
    const [kept] = yield* restarted.ListLocalCheckouts()
    assert.deepStrictEqual(kept?.repository, repository)
    assert.equal(kept?.path, linked.path)

    const onThisDevice = { place: localPlace, repository }
    assert.equal(yield* restarted.GetNewThreadDefaultBranch(onThisDevice), "main")
    assert.sameMembers(
      [...(yield* restarted.ListNewThreadBranches(onThisDevice))],
      ["main", "develop"],
    )
  }),
)

it.live("lists a Followed repository's branches from GitHub, for a Sandbox", () =>
  Effect.gen(function* () {
    const { github, client } = yield* threadsFixture
    const inSandbox = { place: SandboxPlace.make({ providerId: "fake" }), repository }
    const nowhere = { ...inSandbox, repository: { owner: "glass-demo", repo: "nowhere" } }
    const features = Array.from({ length: 150 }, (_, index) => `feature/${index}`)
    github.seedBranches(repository, {
      defaultBranch: "develop",
      branches: ["main", "develop", ...features],
    })

    assert.equal(yield* client.GetNewThreadDefaultBranch(inSandbox), "develop")

    const branches = yield* client.ListNewThreadBranches(inSandbox)
    assert.sameMembers([...branches], ["main", "develop", ...features])

    const missing = yield* client.ListNewThreadBranches(nowhere).pipe(Effect.flip)

    assert.equal(missing._tag, "GitHubUnavailable")

    const missingDefault = yield* client.GetNewThreadDefaultBranch(nowhere).pipe(Effect.flip)

    assert.equal(missingDefault._tag, "GitHubUnavailable")
  }),
)

it.live("fails only the Turn sent while the agent host bundle is missing", () =>
  Effect.gen(function* () {
    const bundle = join(yield* isolatedHome, "agentHost.mjs")
    const f = yield* threadsFixtureWith({ agentHostBundle: bundle })
    const thread = yield* f.start()

    const [failed] = yield* f.transcript(thread.id, settled(1))
    assert.equal(failed?.ended?.ending._tag, "Failed")

    yield* Effect.promise(() => symlink(scriptedHost, bundle))
    yield* f.send(thread.id, "Say hello again")

    const turns = yield* f.transcript(thread.id, settled(2))
    assert.equal(turns.at(-1)?.ended?.ending._tag, "Done")
  }),
)

it.live(
  "starts a Thread in a worktree, on a new branch it names from its base, and lists the newest Thread first",
  () =>
    Effect.gen(function* () {
      const f = yield* threadsWithGit
      const thread = yield* f.start()
      const other = yield* f.start()
      const worktree = f.worktree(thread.id)

      assert.match(thread.name, /^agent\//)
      assert.notEqual(other.name, thread.name)
      assert.equal(gitIn(worktree, "branch", "--show-current"), thread.branch)
      assert.equal(gitIn(worktree, "rev-parse", "HEAD"), f.clone.main)

      const [newest, listed] = yield* until(f.client.WatchThreads().pipe(threadLists))

      assert.equal(newest?.id, other.id)
      assert.deepStrictEqual(
        { id: listed?.id, place: listed?.place, checkout: listed?.checkout },
        { id: thread.id, place: localPlace, checkout: { repository, baseBranch: "main" } },
      )

      const { activities } = yield* f.client.ListActivity({ limit: 10 })
      assert.deepInclude(
        activities.map(({ activity }) => activity),
        ThreadStarted.make({
          threadId: thread.id,
          name: thread.name,
          repository,
          machine: "local",
          harness: "pi",
          message: "Say hello",
        }),
      )
    }),
)

it.live(
  "removes Settled Threads' worktrees and transcripts, keeping uncommitted work until forced, other Threads, and branches",
  () =>
    Effect.gen(function* () {
      const f = yield* threadsWithGit
      const clean = yield* f.start()
      const thread = yield* f.start()
      const going = yield* f.start("hold:never")
      const worktree = f.worktree(thread.id)
      yield* f.transcript(clean.id, settled(1))
      yield* f.transcript(thread.id, settled(1))
      yield* f.transcript(going.id, holding)
      yield* f.client.SettleThread({ threadId: clean.id })
      yield* f.client.SettleThread({ threadId: thread.id })
      yield* Effect.promise(() => writeFile(join(worktree, "notes.txt"), "work in progress"))

      const first = yield* f.client.RemoveSettledThreads({
        threadIds: [clean.id, thread.id],
        force: false,
      })

      assert.deepStrictEqual(first.removed, [clean.id])
      assert.deepStrictEqual(
        first.kept.map(({ thread: { id }, reason }) => [id, reason]),
        [[thread.id, "uncommittedChanges"]],
      )

      const forced = yield* f.client.RemoveSettledThreads({
        threadIds: [thread.id, going.id, "missing", going.id, thread.id],
        force: true,
      })

      assert.deepStrictEqual(forced.removed, [thread.id])
      assert.deepStrictEqual(forced.skipped, [going.id, "missing"])
      assert.deepStrictEqual(forced.failed, [])

      assert.isFalse(existsSync(worktree))
      assert.equal(
        gitIn(f.clone.checkout, "branch", "--list", thread.branch!).replace("*", "").trim(),
        thread.branch,
      )
      assert.deepStrictEqual(
        (yield* until(f.client.WatchThreads().pipe(threadLists))).map(({ id }) => id),
        [going.id],
      )

      const gone = yield* until(f.client.WatchTranscript({ threadId: thread.id })).pipe(Effect.flip)

      assert.equal(gone._tag, "ThreadNotFound")
    }),
)

it.live("removes a Thread whose worktree an earlier removal left half deleted", () =>
  Effect.gen(function* () {
    const f = yield* threadsWithGit
    const thread = yield* f.start()
    const worktree = f.worktree(thread.id)
    yield* f.transcript(thread.id, settled(1))
    yield* Effect.promise(() => rm(join(worktree, ".git")))

    yield* f.client.RemoveThread({ threadId: thread.id })

    assert.isFalse(existsSync(worktree))
    assert.notInclude(gitIn(f.clone.checkout, "worktree", "list"), thread.branch!)
  }),
)

it.live("removes a Thread without unregistering a worktree that's missing for now", () =>
  Effect.gen(function* () {
    const f = yield* threadsWithGit
    const kept = yield* f.start()
    const gone = yield* f.start()
    yield* f.transcript(kept.id, settled(1))
    yield* f.transcript(gone.id, settled(1))
    const worktree = f.worktree(kept.id)
    const away = `${worktree}-away`
    yield* Effect.promise(() => rename(worktree, away))

    yield* f.client.RemoveThread({ threadId: gone.id })

    yield* Effect.promise(() => rename(away, worktree))
    assert.equal(gitIn(worktree, "branch", "--show-current"), kept.branch)
    assert.notInclude(gitIn(f.clone.checkout, "worktree", "list"), gone.branch!)
  }),
)

it.live("unregisters a removed Thread's worktree when the folders above it are gone too", () =>
  Effect.gen(function* () {
    const f = yield* threadsWithGit
    const thread = yield* f.start()
    yield* f.transcript(thread.id, settled(1))
    yield* Effect.promise(() => rm(dirname(f.worktree(thread.id)), { recursive: true }))

    yield* f.client.RemoveThread({ threadId: thread.id })

    assert.notInclude(gitIn(f.clone.checkout, "worktree", "list"), thread.branch!)
  }),
)

it.live(
  "diffs a Thread's files against its base, uncommitted work included, leaving git alone",
  () =>
    Effect.gen(function* () {
      const f = yield* threadsWithGit
      const thread = yield* f.start("Make changes")
      const worktree = f.worktree(thread.id)
      yield* f.transcript(thread.id, settled(1))

      yield* Effect.promise(async () => {
        await writeFile(join(worktree, "committed.txt"), "done\n")
        gitIn(worktree, "add", "committed.txt")
        gitIn(
          worktree,
          "-c",
          "user.name=Thread",
          "-c",
          "user.email=agent@glass.invalid",
          "commit",
          "--quiet",
          "--no-gpg-sign",
          "-m",
          "Commit",
        )
        await writeFile(join(worktree, "staged.txt"), "staged \n")
        gitIn(worktree, "add", "staged.txt")
        await mkdir(join(worktree, "docs dir"))
        await rename(join(worktree, "README.md"), join(worktree, "docs dir", "read é.md"))
        await writeFile(join(worktree, "notes.txt"), "hello\n")
        await writeFile(join(worktree, "logo.bin"), Buffer.from([0, 1]))
      })

      const git = () => ({
        head: gitIn(worktree, "rev-parse", "HEAD"),
        branch: gitIn(worktree, "branch", "--show-current"),
        status: gitIn(worktree, "status", "--porcelain", "-uall"),
      })

      const before = git()
      const { files } = yield* f.client.GetThreadChanges({ threadId: thread.id })
      assert.deepStrictEqual(git(), before)
      assert.equal(before.branch, thread.branch)
      assert.notEqual(before.head, f.clone.main)

      assert.deepStrictEqual(
        files.map(
          (file) =>
            `${file.changeType} ${file.previousPath === null ? "" : `${file.previousPath} → `}${file.path} +${file.additions} -${file.deletions} ${file.patch._tag}`,
        ),
        [
          "added committed.txt +1 -0 TextPatch",
          "renamed README.md → docs dir/read é.md +0 -0 NoTextChanges",
          "added logo.bin +0 -0 BinaryFile",
          "added notes.txt +1 -0 TextPatch",
          "added staged.txt +1 -0 TextPatch",
        ],
      )

      assert.deepStrictEqual(
        files.find(({ path }) => path === "staged.txt")?.patch,
        TextPatch.make({ hunks: "@@ -0,0 +1 @@\n+staged " }),
      )
    }),
)

it.live(
  "keeps a Thread's Feedback notes with the code they were left on until the Thread is removed",
  () =>
    Effect.gen(function* () {
      const f = yield* threadsWithGit
      const thread = yield* f.start("Make changes")
      const worktree = f.worktree(thread.id)
      yield* f.transcript(thread.id, settled(1))
      yield* Effect.promise(() => writeFile(join(worktree, "notes.txt"), "one\ntwo\n"))

      const read = yield* f.client.GetThreadChanges({ threadId: thread.id })
      assert.equal((yield* f.client.GetThreadChanges({ threadId: thread.id })).id, read.id)

      const fields = {
        id: "note-1",
        path: "notes.txt",
        side: "new",
        start: 1,
        end: 2,
        code: "one\ntwo",
        changesId: read.id,
        text: "Say three too",
      } as const

      const note = new LineNote(fields)

      const other = new LineNote({
        ...fields,
        id: "note-2",
        start: 2,
        code: "two",
        text: "Drop",
      })

      const edited = new LineNote({ ...fields, text: "Say three and four" })

      yield* f.client.SaveFeedbackNote({ threadId: thread.id, note })
      yield* f.client.SaveFeedbackNote({ threadId: thread.id, note: other })
      yield* f.client.SaveFeedbackNote({ threadId: thread.id, note: edited })
      yield* f.client.RemoveFeedbackNote({ threadId: thread.id, noteId: other.id })

      yield* Effect.promise(() => writeFile(join(worktree, "notes.txt"), "one\nthree\n"))
      assert.notEqual((yield* f.client.GetThreadChanges({ threadId: thread.id })).id, read.id)

      const restarted = yield* f.restart
      assert.deepStrictEqual(yield* restarted.ListFeedbackNotes({ threadId: thread.id }), [edited])

      yield* restarted.RemoveThread({ threadId: thread.id })

      const gone = yield* restarted.ListFeedbackNotes({ threadId: thread.id }).pipe(Effect.flip)

      assert.equal(gone._tag, "ThreadNotFound")
    }),
)

it.live(
  "queues Feedback notes for the working Thread as one message, taking only the ones sent",
  () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      const thread = yield* f.start("hold:first")
      const threadId = thread.id
      yield* f.transcript(threadId, holding)

      const fields = {
        path: "src/retry.ts",
        side: "new",
        start: 2,
        end: 3,
        code: "attempts++\nreturn send()",
        changesId: "changes-1",
      } as const

      const capAttempts = new LineNote({ ...fields, id: "note-1", text: "Cap the attempts" })
      const keepError = new LineNote({ ...fields, id: "note-2", text: "Keep the last error" })
      const later = new LineNote({ ...fields, id: "note-3", text: "Not sent yet" })

      for (const note of [capAttempts, keepError, later])
        yield* f.client.SaveFeedbackNote({ threadId, note })

      const sent = {
        messageId: crypto.randomUUID(),
        threadId,
        message: "",
        images: [],
        feedback: [capAttempts.id, keepError.id],
      }

      yield* f.client.SendMessage(sent)

      const { queued } = yield* f.watch(threadId, (transcript) => transcript.queued.length === 1)

      assert.deepStrictEqual(queued[0]?.feedback, [capAttempts, keepError])
      assert.deepStrictEqual(yield* f.client.ListFeedbackNotes({ threadId }), [later])

      yield* f.client.SendMessage(sent)
      assert.equal(queued[0]?.id, sent.messageId)

      const again = yield* f.client
        .SendMessage({ ...sent, messageId: crypto.randomUUID() })
        .pipe(Effect.flip)

      assert.equal(again._tag, "ThreadError")
      assert.lengthOf(yield* f.client.ListFeedbackNotes({ threadId }), 1)

      yield* f.release("first")
      yield* f.transcript(threadId, settled(2))

      const restarted = yield* f.restart
      yield* restarted.SendMessage(sent)

      const { turns, queued: left } = yield* f.watch(
        threadId,
        (transcript) => settled(2)(transcript.turns),
        restarted,
      )

      assert.lengthOf(left, 0)
      assert.deepStrictEqual(turns[1]?.feedback, [capAttempts, keepError])

      const received = turns[1]?.parts.flatMap((part) =>
        Predicate.isTagged(part, "Text") && part.text.includes("<glass_feedback>")
          ? [part.text]
          : [],
      )

      assert.include(received?.[0], "Keep the last error")
      assert.include(received?.[0], "attempts++\nreturn send()")
    }),
)

it.live("accepts simultaneous copies once and preserves newer Unsent text on replay", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    const { id: threadId } = yield* f.start("hold:first")
    yield* f.transcript(threadId, holding)

    const reply = {
      threadId,
      messageId: crypto.randomUUID(),
      message: "Next",
      images: [],
      feedback: [],
    }

    yield* f.client.SaveUnsentMessage({ threadId, message: "\tNext\n", images: [] })
    yield* Effect.all([f.client.SendMessage(reply), f.client.SendMessage(reply)], {
      concurrency: "unbounded",
    })
    assert.equal((yield* f.client.GetUnsentMessage({ threadId })).message, "")
    yield* f.client.SaveUnsentMessage({ threadId, message: "Later", images: [] })
    yield* f.client.SendMessage(reply)
    assert.equal((yield* f.client.GetUnsentMessage({ threadId })).message, "Later")
    const { queued } = yield* f.watch(threadId, (transcript) => transcript.queued.length > 0)
    assert.deepStrictEqual(
      queued.map((item) => item.id),
      [reply.messageId],
    )
  }),
)

const queuedFeedback = Effect.gen(function* () {
  const f = yield* threadsFixture
  const thread = yield* f.start("hold:first")
  const threadId = thread.id
  yield* f.transcript(threadId, holding)

  const fields = {
    path: "src/retry.ts",
    side: "old",
    start: 4,
    end: 5,
    code: "attempts++\nreturn send()",
    changesId: "changes-1",
  } as const

  const sent = [
    new LineNote({ ...fields, id: "note-1", text: "Cap the attempts" }),
    new LineNote({ ...fields, id: "note-2", changesId: "changes-0", text: "Keep the error" }),
  ]

  for (const note of sent) yield* f.client.SaveFeedbackNote({ threadId, note })
  yield* f.client.SendMessage({
    messageId: crypto.randomUUID(),
    threadId,
    message: "",
    images: [],
    feedback: ["note-1", "note-2"],
  })

  const { queued } = yield* f.watch(threadId, (transcript) => transcript.queued.length === 1)
  const queuedId = queued[0]!.id

  const newer = new LineNote({ ...fields, id: "note-3", text: "Newer" })
  yield* f.client.SaveFeedbackNote({ threadId, note: newer })

  return { f, threadId, sent, newer, queuedId }
})

it.live(
  "returns a canceled Queued message's Feedback notes beside newer ones, once and durably",
  () =>
    Effect.gen(function* () {
      const { f, threadId, sent, newer, queuedId } = yield* queuedFeedback
      const cancel = { threadId, queuedMessageId: queuedId }
      const restored = [newer, ...sent]

      assert.deepStrictEqual(yield* f.client.CancelQueuedMessage(cancel), restored)
      yield* f.watch(threadId, (transcript) => transcript.queued.length === 0)
      assert.deepStrictEqual(yield* f.client.CancelQueuedMessage(cancel), restored)

      const restarted = yield* f.restart
      yield* restarted.SendMessage({
        threadId,
        messageId: queuedId,
        message: "",
        images: [],
        feedback: sent.map((note) => note.id),
      })
      assert.deepStrictEqual(yield* restarted.ListFeedbackNotes({ threadId }), restored)
    }),
)

it.live("refuses to cancel a Queued message whose Turn started, leaving its feedback sent", () =>
  Effect.gen(function* () {
    const { f, threadId, sent, newer, queuedId } = yield* queuedFeedback

    yield* f.release("first")
    yield* f.transcript(threadId, settled(2))

    const late = yield* f.client
      .CancelQueuedMessage({ threadId, queuedMessageId: queuedId })
      .pipe(Effect.flip)

    assert.equal(late._tag, "QueuedMessageStarted")
    assert.deepStrictEqual(yield* f.client.ListFeedbackNotes({ threadId }), [newer])
    assert.deepStrictEqual((yield* f.transcript(threadId, settled(2)))[1]?.feedback, sent)
  }),
)

it.live("finds a Thread's PR from the branch its agent left checked out, not a fork's", () =>
  Effect.gen(function* () {
    const f = yield* threadsWithGit
    yield* f.client.FollowRepository({ input: "glass-demo/greeter" })

    const fromBranch = {
      owner: "glass-demo",
      repo: "greeter",
      author: VIEWER.login,
      headBranch: "feature/greeting",
      base: { sha: "b0", files: {} },
      head: { sha: "h1", files: {} },
    }

    f.github.seedPullRequest({ ...fromBranch, number: 7, updatedAt: "2026-11-01T00:00:00Z" })
    f.github.seedPullRequest({
      ...fromBranch,
      number: 8,
      isCrossRepository: true,
      updatedAt: "2026-11-02T00:00:00Z",
    })

    const thread = yield* f.start("hold:first")
    yield* f.transcript(thread.id, holding)
    gitIn(f.worktree(thread.id), "switch", "--quiet", "-c", "feature/greeting")
    yield* f.release("first")

    const [found] = yield* until(
      f.client.WatchThreadPullRequests().pipe(
        listValues,
        Stream.map((listed) => listed.filter(({ threadId }) => threadId === thread.id)),
      ),
      (listed) => listed.length > 0,
    )

    assert.equal(found?.ref.number, 7)

    const [listed] = yield* until(f.client.WatchThreads().pipe(threadLists))

    assert.equal(listed?.branch, "feature/greeting")
  }),
)

it.live(
  "finds the PR of a Thread in a repository the user doesn't follow, listing it nowhere",
  () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      const { thread } = yield* pullRequestFor(f, 7, undefined, { author: VIEWER.login })

      const [found] = yield* until(f.client.WatchThreadPullRequests().pipe(listValues))
      assert.deepStrictEqual([found?.threadId, found?.ref.number], [thread.id, 7])

      const listings = yield* f.client.ListPullRequests()
      assert.deepStrictEqual(listings["my-prs"], [])
    }),
)

it.live("shows a Thread's PR as merged before GitHub's search catches up on the merge", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    yield* f.client.FollowRepository({ input: "glass-demo/greeter" })

    const thread = yield* f.start("hold:first")
    yield* f.transcript(thread.id, holding)

    const pr = f.github.seedPullRequest({
      owner: "glass-demo",
      repo: "greeter",
      author: VIEWER.login,
      headBranch: thread.branch!,
      base: { sha: "b0", files: {} },
      head: { sha: "h1", files: {} },
    })

    yield* f.release("first")

    const stateOf = (tag: "Open" | "Merged") =>
      until(
        f.client.WatchThreadPullRequests().pipe(listValues),
        (listed) =>
          listed.some(({ threadId, state }) => threadId === thread.id && state._tag === tag),
        `Thread's PR ${tag}`,
      )

    yield* stateOf("Open")

    f.github.unindexedPullRequests.add(pr.id)
    pr.edit({ state: "MERGED" })
    yield* f.client.ListPullRequests()

    yield* stateOf("Merged")
  }),
)

it.live("leaves out a merged PR from before the Thread on a branch name it reused", () =>
  Effect.gen(function* () {
    const f = yield* threadsWithGit
    yield* f.client.FollowRepository({ input: "glass-demo/greeter" })

    const merged = {
      owner: "glass-demo",
      repo: "greeter",
      author: VIEWER.login,
      state: "MERGED",
      base: { sha: "b0", files: {} },
      head: { sha: "h1", files: {} },
    } as const

    f.github.seedPullRequest({
      ...merged,
      number: 7,
      headBranch: "feature/reused",
      createdAt: "2020-01-01T00:00:00Z",
    })

    const reused = yield* f.start("hold:reused")
    yield* f.transcript(reused.id, holding)
    gitIn(f.worktree(reused.id), "switch", "--quiet", "-c", "feature/reused")
    yield* f.release("reused")
    yield* f.transcript(reused.id, settled(1))

    const fresh = yield* f.start("hold:fresh")
    yield* f.transcript(fresh.id, holding)
    gitIn(f.worktree(fresh.id), "switch", "--quiet", "-c", "feature/fresh")
    f.github.seedPullRequest({ ...merged, number: 8, headBranch: "feature/fresh" })
    yield* f.release("fresh")

    const listed = yield* until(
      f.client.WatchThreadPullRequests().pipe(listValues),
      (found) => found.length > 0,
    )

    assert.deepStrictEqual(
      listed.map(({ threadId, ref }) => [threadId, ref.number]),
      [[fresh.id, 8]],
    )

    f.github.seedPullRequest({ ...merged, number: 9, headBranch: "feature/reused" })
    yield* f.client.ListPullRequests()

    yield* until(f.client.WatchThreadPullRequests().pipe(listValues), (found) =>
      found.some(({ threadId, ref }) => threadId === reused.id && ref.number === 9),
    )

    const later = yield* f.start("hold:later")
    yield* f.transcript(later.id, holding)
    gitIn(f.worktree(later.id), "switch", "--quiet", "--ignore-other-worktrees", "feature/reused")
    yield* f.release("later")
    yield* f.transcript(later.id, settled(1))
    f.github.seedPullRequest({ ...merged, number: 10, headBranch: "feature/reused" })
    yield* f.client.ListPullRequests()

    yield* until(f.client.WatchThreadPullRequests().pipe(listValues), (found) =>
      found.some(({ threadId, ref }) => threadId === later.id && ref.number === 10),
    )
  }),
)

it.live(
  "tracks every PR a Thread opens in one Turn, and settles it once all ended and one merged",
  () =>
    Effect.gen(function* () {
      const f = yield* threadsWithGit
      yield* f.client.FollowRepository({ input: "glass-demo/greeter" })
      const thread = yield* f.start("hold:first")
      yield* f.transcript(thread.id, holding)

      const open = Effect.fnUntraced(function* (number: number, author: string = VIEWER.login) {
        const headBranch = `feature/part-${number}`
        gitIn(f.worktree(thread.id), "switch", "--quiet", "-c", headBranch)

        return f.github.seedPullRequest({
          ...greeterPullRequest(number, headBranch),
          author,
          createdAt: yield* minutesFromNow(number),
        })
      })

      yield* open(6, "colleague")
      const first = yield* open(7)
      const second = yield* open(8)
      const third = yield* open(9)
      f.github.seedPullRequest({
        ...greeterPullRequest(10, "feature/part-9"),
        createdAt: yield* minutesFromNow(10),
        state: "MERGED",
      })
      yield* f.release("first")

      const states = (client: typeof f.client, ...expected: ReadonlyArray<string>) =>
        until(
          client.WatchThreadPullRequests().pipe(
            listValues,
            Stream.map((listed) => listed.map(({ ref, state }) => `${ref.number} ${state._tag}`)),
          ),
          (listed) => listed.join() === expected.join(),
          expected.join(),
        )

      yield* states(f.client, "7 Open", "8 Open", "9 Open", "10 Merged")

      third.edit({ state: "MERGED" })
      yield* f.client.ListPullRequests()
      yield* states(f.client, "7 Open", "8 Open", "9 Merged", "10 Merged")
      assert.notInclude(yield* until(watchSettledIds(f.client)), thread.id)

      first.edit({ state: "MERGED" })
      second.edit({ state: "CLOSED" })
      yield* f.client.ListPullRequests()
      yield* states(f.client, "7 Merged", "8 Closed", "9 Merged", "10 Merged")
      yield* settledWhen(f.client, (ids) => ids.includes(thread.id))

      yield* states(yield* f.restart, "7 Merged", "8 Closed", "9 Merged", "10 Merged")
    }),
)

it.live("keeps a branch's merged PR beside the next one opened from it", () =>
  Effect.gen(function* () {
    const f = yield* threadWithPullRequest
    f.pullRequest.edit({ state: "MERGED" })
    yield* f.client.ListPullRequests()
    yield* settledWhen(f.client, (ids) => ids.includes(f.thread.id))

    f.github.seedPullRequest(greeterPullRequest(8, f.thread.branch!))
    yield* f.client.ListPullRequests()

    const listed = yield* until(
      f.client.WatchThreadPullRequests().pipe(listValues),
      (found) => found.length === 2,
    )

    assert.deepStrictEqual(
      listed.map(({ ref, state }) => [ref.number, state._tag]),
      [
        [7, "Merged"],
        [8, "Open"],
      ],
    )
    yield* settledWhen(f.client, (ids) => !ids.includes(f.thread.id))
  }),
)

it.live("reads only the Thread's repository when its Turn ends, and keeps the others' PRs", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    yield* f.client.FollowRepository({ input: "glass-demo/greeter" })
    yield* f.client.FollowRepository({ input: "glass-demo/other" })
    f.github.seedPullRequest({ ...greeterPullRequest(3, "feature/other"), repo: "other" })

    const thread = yield* f.start("hold:first")
    yield* f.transcript(thread.id, holding)
    yield* f.client.ListPullRequests()

    const listRequests = () =>
      f.github.graphQLRequests.flatMap((request) => {
        if (request.operationName === "RepositoryPullRequests")
          return [`${request.variables.owner}/${request.variables.name}`]

        return request.operationName === "SearchPullRequests" ? [request.variables.query] : []
      })

    const beforeEnd = listRequests().length
    const opened = f.github.seedPullRequest(greeterPullRequest(7, thread.branch!))
    f.github.unindexedPullRequests.add(opened.id)
    yield* f.release("first")

    yield* until(
      f.client.WatchThreadPullRequests().pipe(listValues),
      (listed) => listed.some(({ threadId, ref }) => threadId === thread.id && ref.number === 7),
      "the PR search can't see yet",
    )

    assert.deepStrictEqual(listRequests().slice(beforeEnd), ["glass-demo/greeter"])

    const latest = yield* until(f.client.WatchPullRequests())
    assert(Predicate.isTagged(latest, "Listed"))
    assert.deepStrictEqual(
      latest.listings["my-prs"].map(({ repository: { repo }, pullRequests }) => [
        repo,
        pullRequests.map(({ ref }) => ref.number),
      ]),
      [
        ["greeter", [7]],
        ["other", [3]],
      ],
    )
  }),
)

it.live("settles a Thread whose agent opened and merged its PR within one Turn, once it ends", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    yield* f.client.FollowRepository({ input: "glass-demo/greeter" })
    const thread = yield* f.start("hold:first")
    yield* f.transcript(thread.id, holding)

    const reads = () =>
      f.github.graphQLRequests.flatMap(({ operationName }) =>
        operationName === "RepositoryPullRequests" ||
        operationName === "EndedBranchPullRequests" ||
        operationName === "SearchPullRequests"
          ? [operationName]
          : [],
      )

    yield* f.client.ListPullRequests()
    yield* eventually(Effect.sync(() => assert.equal(reads().at(-1), "EndedBranchPullRequests")))

    const beforeEnd = reads().length
    f.github.seedPullRequest(greeterPullRequest(7, thread.branch!)).edit({ state: "MERGED" })
    yield* f.release("first")
    yield* settledWhen(f.client, (ids) => ids.includes(thread.id))

    const turnEnd = ["RepositoryPullRequests", "EndedBranchPullRequests"]
    assert.deepStrictEqual(reads().slice(beforeEnd), turnEnd)

    const merged = { ...greeterPullRequest(8, thread.branch!), state: "MERGED" } as const
    f.github.seedPullRequest({ ...merged, author: "colleague" })
    f.github.seedPullRequest({ ...merged, number: 9, createdAt: "2020-01-01T00:00:00Z" })

    const beforeLater = reads().length

    for (const turns of [2, 3]) {
      yield* f.send(thread.id, "Explain the greeting")
      yield* f.transcript(thread.id, settled(turns))
      yield* eventually(
        Effect.sync(() =>
          assert.deepStrictEqual(
            reads().slice(beforeLater),
            Array.from({ length: turns - 1 }, () => turnEnd).flat(),
          ),
        ),
      )
    }
  }),
)

it.live("finds the PR of the base branch its agent switched to once the Turn ends", () =>
  Effect.gen(function* () {
    const f = yield* threadWithPullRequest
    const { baseBranch } = f.thread.checkout!
    moveBranch(f.worktree(f.thread.id), { branch: baseBranch })
    f.github.seedPullRequest(greeterPullRequest(8, baseBranch))

    yield* f.send(f.thread.id, "Carry on from the base branch")

    yield* until(f.client.WatchThreadPullRequests().pipe(listValues), (listed) =>
      listed.some(({ threadId, ref }) => threadId === f.thread.id && ref.number === 8),
    )
  }),
)

it.live("reads a repository once more when several Turns end together", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    yield* f.client.FollowRepository({ input: "glass-demo/greeter" })

    const gates = [1, 2, 3, 4, 5, 6]
    const threads = yield* Effect.forEach(gates, (n) => f.start(`hold:burst-${n}`))
    yield* Effect.forEach(threads, (thread) => f.transcript(thread.id, holding), { discard: true })
    yield* f.client.ListPullRequests()

    const reads = () =>
      f.github.graphQLRequests.filter(
        (request) => request.operationName === "RepositoryPullRequests",
      ).length

    const beforeEnd = reads()

    yield* Effect.forEach(threads, (thread, index) =>
      Effect.sync(() => {
        f.github.seedPullRequest(greeterPullRequest(20 + index, thread.branch!))
      }),
    )
    yield* Effect.forEach(gates, (n) => f.release(`burst-${n}`), { discard: true })

    yield* until(
      f.client.WatchThreadPullRequests().pipe(listValues),
      (listed) =>
        threads.every((thread, index) =>
          listed.some(({ threadId, ref }) => threadId === thread.id && ref.number === 20 + index),
        ),
      "every Thread's PR from the Turns that ended together",
    )
    yield* Effect.forEach(threads, (thread) => f.transcript(thread.id, settled(1)), {
      discard: true,
    })
    yield* f.client.ListPullRequests()

    const afterEnd = reads() - beforeEnd
    assert.ok(afterEnd >= 1)
    assert.ok(afterEnd <= 3)
  }),
)

it.live(
  "says what GitHub knows of a Thread's open PR, and that conflicts are unknown when Glass can't read them",
  () =>
    Effect.gen(function* () {
      let failing: string | null = null

      const f = yield* threadsFixtureWith({
        beforeRequest: ({ path, graphql }) =>
          failing === (graphql?.operationName ?? path) ? 500 : undefined,
      })

      yield* f.client.FollowRepository({ input: "glass-demo/greeter" })

      const { pullRequest } = yield* pullRequestFor(f, 7, undefined, {
        isDraft: true,
        checks: "SUCCESS",
        mergeable: "CONFLICTING",
      })

      pullRequest.addReview({ author: "mona", state: "CHANGES_REQUESTED" })

      const listsAs = Effect.fnUntraced(function* (mergeConflict: boolean | null, isDraft = true) {
        yield* Effect.ignore(f.client.ListPullRequests())

        const [found] = yield* until(
          f.client.WatchThreadPullRequests().pipe(listValues),
          ([one]) =>
            one !== undefined &&
            Predicate.isTagged(one.state, "Open") &&
            one.state.changesRequested &&
            one.state.isDraft === isDraft &&
            one.state.mergeConflict === mergeConflict,
        )

        assert.deepStrictEqual(
          found?.state,
          PullRequestOpen.make({
            head: "h7",
            checks: "passing",
            isDraft,
            mergeConflict,
            changesRequested: true,
          }),
        )
      })

      yield* listsAs(true)

      pullRequest.mergeable = "MERGEABLE"
      yield* listsAs(false)

      for (const request of ["PullRequestObservations", "/user"]) {
        failing = request
        yield* listsAs(null)

        failing = null
        yield* listsAs(false)
      }

      failing = "SearchPullRequests"
      pullRequest.edit({ isDraft: false })
      yield* listsAs(false, false)

      failing = null
      pullRequest.mergeable = "UNKNOWN"
      yield* listsAs(null, false)
    }),
)

it.live("settles a Thread whose PR merged after its branch was renamed", () =>
  Effect.gen(function* () {
    const f = yield* threadWithPullRequest
    moveBranch(f.worktree(f.thread.id), { branch: "feature/renamed" })
    yield* f.client.SendMessage({
      messageId: crypto.randomUUID(),
      threadId: f.thread.id,
      message: "Carry on",
      images: [],
      feedback: [],
    })
    yield* f.transcript(f.thread.id, settled(2))
    yield* until(f.client.WatchThreads().pipe(threadLists), (threads) =>
      threads.some(({ id, branch }) => id === f.thread.id && branch === "feature/renamed"),
    )

    f.pullRequest.edit({ state: "MERGED" })
    yield* f.client.ListPullRequests()
    yield* settledWhen(f.client, (ids) => ids.includes(f.thread.id))
  }),
)

const greetingName: ThreadNameAnswer = { title: "Fix the greeting", branch: "fix/greeting" }

it.live("names a Local Thread past a branch pushed since its checkout last fetched", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixtureWith({
      git: true,
      agentRunners: fakeAgentRunners(() => greetingName),
    })

    gitIn(f.clone.origin!, "branch", "fix/greeting", "main")

    const thread = yield* f.start()
    yield* until(f.client.WatchThreads().pipe(threadLists), (threads) =>
      threads.some(({ id, branch }) => id === thread.id && branch === "fix/greeting-2"),
    )
    assert.equal(gitIn(f.worktree(thread.id), "branch", "--show-current"), "fix/greeting-2")
  }),
)

const heldNamer = (answer: Effect.Effect<ThreadNameAnswer>) =>
  Layer.succeed(
    AgentRunners,
    AgentRunners.of({
      select: () =>
        Effect.succeed({
          run: (task) =>
            answer.pipe(Effect.flatMap(Schema.decodeUnknownEffect(task.answer)), Effect.orDie),
        }),
    }),
  )

const threadListed = (
  client: Pick<Effect.Success<typeof threadsFixture>["client"], "WatchThreads">,
  threadId: string,
  arrived: (found: Thread) => boolean,
) =>
  until(
    client.WatchThreads().pipe(
      threadLists,
      Stream.map((threads) => threads.find(({ id }) => id === threadId)),
    ),
    (found): found is Thread => found !== undefined && arrived(found),
    `Thread listed with ${arrived.toString()}`,
  )

it.live("waits for Thread naming before reading the repository a Turn ended in", () =>
  Effect.gen(function* () {
    const asked = yield* Deferred.make<void>()
    const named = yield* Deferred.make<void>()
    const readsWhileNaming: Array<string> = []
    let namingHeld = true

    const f = yield* threadsFixtureWith({
      git: true,
      agentRunners: heldNamer(
        Deferred.succeed(asked, undefined).pipe(
          Effect.andThen(Deferred.await(named)),
          Effect.as(greetingName),
        ),
      ),
      beforeRequest: ({ graphql }) => {
        if (namingHeld && graphql?.operationName === "RepositoryPullRequests")
          readsWhileNaming.push(graphql.operationName)

        return undefined
      },
    })

    yield* f.client.FollowRepository({ input: "glass-demo/greeter" })

    const thread = yield* f.start("hold:first")
    yield* Deferred.await(asked)
    yield* f.transcript(thread.id, holding)
    yield* f.client.ListPullRequests()
    readsWhileNaming.length = 0
    f.github.seedPullRequest(greeterPullRequest(7, greetingName.branch))
    yield* f.release("first")
    yield* f.transcript(thread.id, settled(1))

    yield* Deferred.succeed(named, undefined)
    yield* threadListed(f.client, thread.id, ({ name }) => name === greetingName.title)
    namingHeld = false
    yield* until(
      f.client.WatchThreadPullRequests().pipe(listValues),
      (listed) => listed.some(({ threadId, ref }) => threadId === thread.id && ref.number === 7),
      "the Thread's PR after naming",
    )

    assert.deepStrictEqual(readsWhileNaming, [])
  }),
)

it.live("keeps the branch a Local Thread's agent switched to before its name arrived", () =>
  Effect.gen(function* () {
    const named = yield* Deferred.make<void>()

    const f = yield* threadsFixtureWith({
      git: true,
      agentRunners: heldNamer(Deferred.await(named).pipe(Effect.as(greetingName))),
    })

    const listed = (arrived: (found: Thread) => boolean) =>
      threadListed(f.client, thread.id, arrived)

    const thread = yield* f.start("hold:first")
    yield* f.transcript(thread.id, holding)
    gitIn(f.worktree(thread.id), "switch", "--quiet", "-c", "feature/greeting")
    yield* f.release("first")
    yield* listed(({ branch }) => branch === "feature/greeting")
    yield* Deferred.succeed(named, undefined)

    assert.equal(
      (yield* listed(({ name }) => name === greetingName.title)).branch,
      "feature/greeting",
    )
    assert.equal(gitIn(f.worktree(thread.id), "branch", "--show-current"), "feature/greeting")
  }),
)

it.live("names a Local Thread's branch after a restart cut its naming short", () =>
  Effect.gen(function* () {
    const asked = yield* Deferred.make<void>()

    let answer: Effect.Effect<ThreadNameAnswer> = Deferred.succeed(asked, undefined).pipe(
      Effect.andThen(Effect.never),
    )

    const f = yield* threadsFixtureWith({
      git: true,
      agentRunners: heldNamer(Effect.suspend(() => answer)),
    })

    const thread = yield* f.start()
    yield* Deferred.await(asked)
    answer = Effect.succeed(greetingName)
    const client = yield* f.restart

    yield* until(client.WatchThreads().pipe(threadLists), (threads) =>
      threads.some(
        ({ id, name, branch }) =>
          id === thread.id && name === greetingName.title && branch === greetingName.branch,
      ),
    )
    assert.equal(gitIn(f.worktree(thread.id), "branch", "--show-current"), "fix/greeting")
  }),
)

it.live("marks the To-dos a Thread started from done once its PR merges", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    yield* f.client.FollowRepository({ input: "glass-demo/greeter" })
    yield* f.client.AddToDo({ title: "Fix spacing", notes: "" })
    yield* f.client.AddToDo({ title: "Tidy later", notes: "" })

    const thread = yield* f.start(`hold:first
${toDoMention({ id: 1, title: "Fix spacing" })}`)

    yield* f.transcript(thread.id, holding)

    const pr = f.github.seedPullRequest({
      owner: "glass-demo",
      repo: "greeter",
      author: VIEWER.login,
      number: 7,
      headBranch: thread.branch!,
      base: { sha: "b0", files: {} },
      head: { sha: "h1", files: {} },
    })

    yield* f.release("first")
    yield* f.transcript(thread.id, settled(1))
    yield* f.send(thread.id, toDoMention({ id: 2, title: "Tidy later" }))
    yield* f.transcript(thread.id, settled(2))

    const finished = yield* until(f.client.WatchToDos().pipe(listValues), (toDos) =>
      toDos.some(({ done }) => done),
    ).pipe(Effect.forkChild)

    pr.edit({ state: "MERGED" })
    yield* f.client.ListPullRequests()

    const listed = yield* Fiber.join(finished)

    assert.deepStrictEqual(
      listed.map(({ title, done }) => ({ title, done })),
      [
        { title: "Tidy later", done: false },
        { title: "Fix spacing", done: true },
      ],
    )
  }),
)

const heldLookUps = Effect.gen(function* () {
  const lookingUp = yield* Deferred.make<void>()
  const answered = yield* Deferred.make<void>()
  const held = new Set<string>()

  const f = yield* threadsFixtureWith({
    beforeRequest: ({ graphql }) => {
      if (graphql === undefined || !held.has(graphql.operationName)) return undefined

      return Effect.when(
        Deferred.succeed(lookingUp, undefined),
        Effect.succeed(graphql.operationName === "EndedBranchPullRequests"),
      ).pipe(Effect.andThen(Deferred.await(answered)), Effect.as(undefined))
    },
  })

  yield* Effect.addFinalizer(() => Deferred.succeed(answered, undefined))
  yield* f.client.FollowRepository({ input: "glass-demo/greeter" })

  return {
    f,
    refreshUntilLookUp: Effect.gen(function* () {
      held.add("EndedBranchPullRequests")
      yield* f.client.ListPullRequests()
      held.add("SearchPullRequests")
      yield* Deferred.await(lookingUp)
    }),
  }
})

const listedOnceMerged = (f: Effect.Success<typeof threadsFixture>, number: number) =>
  until(f.client.WatchThreadPullRequests().pipe(listValues), (listed) =>
    listed.some(({ ref, state }) => ref.number === number && Predicate.isTagged(state, "Merged")),
  )

it.live("settles a Thread merged from Glass while a refresh still waits on GitHub", () =>
  Effect.gen(function* () {
    const { f, refreshUntilLookUp } = yield* heldLookUps
    const { thread, pullRequest } = yield* pullRequestFor(f, 7)

    yield* refreshUntilLookUp
    yield* pressMerge(f.client, pullRequest)
    yield* settledWhen(f.client, (ids) => ids.includes(thread.id))

    assert.deepStrictEqual(
      (yield* listedOnceMerged(f, 7)).map(({ state }) => state),
      [
        PullRequestMerged.make({
          mergedAt: DateTime.makeUnsafe(pullRequest.mergedAt ?? ""),
          head: "h7",
        }),
      ],
    )
  }),
)

it.live("lists a Thread's newly opened PR beside the one merged from Glass", () =>
  Effect.gen(function* () {
    const { f, refreshUntilLookUp } = yield* heldLookUps
    const { thread, pullRequest } = yield* pullRequestFor(f, 7)

    moveBranch(f.worktree(thread.id), { branch: "feature/next" })
    yield* f.send(thread.id, "Carry on")
    yield* f.transcript(thread.id, settled(2))
    yield* until(f.client.WatchThreads().pipe(threadLists), (threads) =>
      threads.some(({ id, branch }) => id === thread.id && branch === "feature/next"),
    )
    f.github.seedPullRequest(greeterPullRequest(8, "feature/next"))

    yield* refreshUntilLookUp
    yield* pressMerge(f.client, pullRequest)

    assert.deepStrictEqual(
      (yield* listedOnceMerged(f, 7)).map(({ ref, state }) => [ref.number, state._tag]),
      [
        [7, "Merged"],
        [8, "Open"],
      ],
    )
  }),
)

it.live("keeps a Thread open when its merge waits or GitHub refuses it", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    yield* f.client.FollowRepository({ input: "glass-demo/greeter" })

    const automatic = yield* pullRequestFor(f, 7, undefined, { mergeStateStatus: "BLOCKED" })
    const queued = yield* pullRequestFor(f, 8, undefined, { mergeQueue: true })
    const refused = yield* pullRequestFor(f, 9, undefined, { mergeStateStatus: "BLOCKED" })
    const merged = yield* pullRequestFor(f, 10)

    yield* pressMerge(f.client, automatic.pullRequest, MergeWhenReady.make({ method: "merge" }))
    yield* pressMerge(f.client, queued.pullRequest, AddToMergeQueue.make({}))
    yield* pressMerge(f.client, refused.pullRequest, Merge.make({ method: "merge" })).pipe(
      Effect.flip,
    )
    yield* pressMerge(f.client, merged.pullRequest)

    assert.deepStrictEqual(yield* settledWhen(f.client, (ids) => ids.length > 0), [
      merged.thread.id,
    ])
  }),
)

it.live("keeps a PR merged from Glass merged when an older refresh lands, and tells it once", () =>
  Effect.gen(function* () {
    const reading = yield* Deferred.make<void>()
    const landing = yield* Deferred.make<void>()
    let older = false

    const f = yield* threadsFixtureWith({
      beforeRequest: ({ graphql }) =>
        older && graphql?.operationName === "PullRequestObservations"
          ? Deferred.succeed(reading, undefined).pipe(
              Effect.andThen(Deferred.await(landing)),
              Effect.as(503),
            )
          : undefined,
    })

    yield* f.client.FollowRepository({ input: "glass-demo/greeter" })
    const { thread, pullRequest } = yield* pullRequestFor(f, 7)
    const next = yield* f.start()
    yield* f.transcript(next.id, settled(1))
    const follower = yield* f.start(subscribe("Watch it", pullRequest, ["PullRequestMerged"]))
    yield* f.transcript(follower.id, settled(1))

    yield* eventually(
      Effect.sync(() =>
        assert.lengthOf(
          f.github.graphQLRequests.filter(
            ({ operationName }) => operationName === "RepositoryPullRequests",
          ),
          4,
        ),
      ),
    )
    yield* f.client.ListPullRequests()

    f.github.seedPullRequest(greeterPullRequest(8, next.branch!))

    older = true
    const refresh = yield* f.client.ListPullRequests().pipe(Effect.forkChild)
    yield* Deferred.await(reading)

    yield* pressMerge(f.client, pullRequest)
    yield* settledWhen(f.client, (ids) => ids.includes(thread.id))
    older = false
    yield* Deferred.succeed(landing, undefined)

    const listings = yield* Fiber.join(refresh)
    assert.deepStrictEqual(
      listings["my-prs"].flatMap(({ pullRequests }) => pullRequests.map(({ ref }) => ref.number)),
      [8, 7],
    )

    const listed = yield* until(f.client.WatchThreadPullRequests().pipe(listValues), (found) =>
      found.some(({ ref }) => ref.number === 8),
    )

    assert.sameDeepMembers(
      listed.map(({ ref, state }) => [ref.number, state._tag]),
      [
        [7, "Merged"],
        [8, "Open"],
      ],
    )

    yield* f.client.ListPullRequests()
    yield* f.transcript(follower.id, settled(2))
    const { events } = yield* eventsTool(f)
    assert.deepStrictEqual(
      (yield* events()).map(({ _tag }) => _tag),
      ["PullRequestMerged"],
    )
  }),
)

it.live(
  "lists a Thread as working while its Turn runs, then settles it by hand once its Turn ends, until it is brought back",
  () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture

      const working = yield* Stream.toPull(watchWorkingIds(f.client))

      assert.deepStrictEqual(yield* working, [[]])

      const thread = yield* f.start("hold:first")
      yield* f.transcript(thread.id, holding)
      assert.deepStrictEqual(yield* working, [[thread.id]])

      yield* f.release("first")
      yield* f.transcript(thread.id, settled(1))
      assert.deepStrictEqual(yield* working, [[]])

      yield* f.client.SettleThread({ threadId: thread.id })
      yield* settledWhen(f.client, (ids) => ids.includes(thread.id))

      yield* f.client.BringBackThread({ threadId: thread.id })
      yield* settledWhen(f.client, (ids) => !ids.includes(thread.id))
    }),
)

it.live(
  "settles a going Thread by stopping its Turn, which expires the request waiting on the user",
  () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture

      const running = yield* f.start("hold:never")
      yield* f.transcript(running.id, holding)
      const asking = yield* f.start("Please ask a question")
      yield* f.transcript(asking.id, (turns) =>
        turns.some(({ parts }) => parts.some(Predicate.isTagged("Question"))),
      )

      yield* f.client.SettleThread({ threadId: running.id })
      yield* f.client.SettleThread({ threadId: asking.id })
      yield* settledWhen(f.client, (ids) => ids.includes(running.id) && ids.includes(asking.id))

      const [stopped] = yield* f.transcript(running.id, settled(1))
      assert.strictEqual(stopped?.ended?.ending._tag, "Stopped")

      const [asked] = yield* f.transcript(asking.id, settled(1))
      assert.deepStrictEqual(
        asked?.parts.flatMap((part) => (Predicate.isTagged(part, "Question") ? [part.status] : [])),
        ["expired"],
      )
    }),
)

it.live("settles a Thread with a background task once settling stops the task", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    const thread = yield* f.start("Please start a background task")

    yield* until(watchWorkingIds(f.client), (ids) => ids.includes(thread.id))
    yield* f.transcript(thread.id, settled(1))

    yield* f.client.SettleThread({ threadId: thread.id })
    yield* settledWhen(f.client, (ids) => ids.includes(thread.id))
  }),
)

it.live(
  "settles a Thread whose background task won't stop, but keeps it out of Settled while the task runs",
  () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      const thread = yield* f.start("Please start a background task that won't stop")

      yield* until(watchWorkingIds(f.client), (ids) => ids.includes(thread.id))
      yield* f.transcript(thread.id, settled(1))

      yield* f.client.SettleThread({ threadId: thread.id })
      const settledNow = yield* until(watchSettledIds(f.client))

      assert.notInclude(settledNow, thread.id)
    }),
)

it.live("keeps the name the user gave while Glass was naming, and still names the branch", () =>
  Effect.gen(function* () {
    const asked = yield* Deferred.make<void>()
    const answered = yield* Deferred.make<void>()

    const f = yield* threadsFixtureWith({
      git: true,
      agentRunners: heldNamer(
        Deferred.succeed(asked, undefined).pipe(
          Effect.andThen(Deferred.await(answered)),
          Effect.as(greetingName),
        ),
      ),
    })

    const thread = yield* f.start()
    yield* Deferred.await(asked)

    yield* f.client.RenameThread({ threadId: thread.id, name: "My greeting" })
    assert.equal(
      (yield* threadListed(f.client, thread.id, ({ name }) => name === "My greeting")).branch,
      thread.branch,
    )

    yield* Deferred.succeed(answered, undefined)

    const named = yield* threadListed(
      f.client,
      thread.id,
      ({ branch }) => branch === greetingName.branch,
    )

    assert.equal(named.name, "My greeting")
    assert.equal(gitIn(f.worktree(thread.id), "branch", "--show-current"), greetingName.branch)

    const restarted = yield* threadListed(yield* f.restart, thread.id, () => true)

    assert.equal(restarted.name, "My greeting")
    assert.equal(restarted.branch, greetingName.branch)
  }),
)

it.live("names a Lead's branch but keeps the Lead's own name", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixtureWith({
      git: true,
      agentRunners: fakeAgentRunners(() => greetingName),
    })

    const lead = yield* f.startLead("Fix the greeting.")

    const named = yield* until(
      f.client.WatchThreads().pipe(
        threadLists,
        Stream.map((threads) => threads.find(({ id }) => id === lead.id)),
      ),
      (found) => found?.branch === "fix/greeting",
    )

    assert.equal(named?.name, "Greeter")
    assert.equal(gitIn(f.worktree(lead.id), "branch", "--show-current"), named?.branch)
  }),
)

it.live("runs a Lead without a repository in a folder of its own, deleted once removed", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    const lead = yield* f.startLead("The greeting.", undefined, null)
    const folder = join(f.home, ".project-glass", "threads", lead.id)
    const fromLead = callsFrom(f, lead.id)

    const child = createdBy(yield* fromLead(glassCall("create_thread", thisDevice("Say hi"))))

    assert.deepStrictEqual(
      [lead, child].map(({ checkout, branch }) => [checkout, branch]),
      [
        [null, null],
        [{ repository, baseBranch: "main" }, placeholderBranch(child.id)],
      ],
    )

    const { files } = yield* f.client.GetThreadChanges({ threadId: lead.id })
    assert.deepStrictEqual(files, [])
    assert.isTrue(existsSync(folder))

    yield* f.client.RemoveThread({ threadId: lead.id })
    assert.isFalse(existsSync(folder))
    assert.isTrue(existsSync(f.worktree(child.id)))
  }),
)

it.live("never settles a Lead on its own, though its PR merged", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture
    yield* f.client.FollowRepository({ input: "glass-demo/greeter" })

    const lead = yield* f.startLead("The greeting.")
    const thread = yield* f.start("hold:thread")
    yield* f.send(lead.id, "hold:lead")

    const prs = yield* Effect.forEach([lead, thread], ({ id, branch }, index) =>
      Effect.gen(function* () {
        const number = 7 + index
        yield* f.transcript(id, holding)

        return f.github.seedPullRequest({
          owner: "glass-demo",
          repo: "greeter",
          author: VIEWER.login,
          number,
          headBranch: branch!,
          base: { sha: "b0", files: {} },
          head: { sha: `h${number}`, files: {} },
        })
      }),
    )

    yield* f.release("lead")
    yield* f.release("thread")
    yield* f.transcript(lead.id, settled(1))
    yield* f.transcript(thread.id, settled(1))

    yield* until(
      f.client.WatchThreadPullRequests().pipe(listValues),
      (listed) => listed.length === 2,
    )

    for (const pr of prs) pr.edit({ state: "MERGED" })
    yield* f.client.ListPullRequests()

    yield* until(
      f.client.WatchThreadPullRequests().pipe(listValues),
      (listed) =>
        listed.length === 2 && listed.every(({ state }) => Predicate.isTagged(state, "Merged")),
    )

    const ids = yield* until(watchSettledIds(f.client), (listed) => listed.includes(thread.id))

    assert.notInclude(ids, lead.id)
  }),
)

it.live(
  "settles a Thread once its PR merges, until the user writes, steers, or brings it back",
  () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      yield* f.client.FollowRepository({ input: "glass-demo/greeter" })

      const onPullRequest = Effect.fnUntraced(function* (gate: string, number: number) {
        const thread = yield* f.start(`hold:${gate}`)
        yield* f.transcript(thread.id, holding)

        const pr = f.github.seedPullRequest({
          owner: "glass-demo",
          repo: "greeter",
          author: VIEWER.login,
          number,
          headBranch: thread.branch!,
          base: { sha: "b0", files: {} },
          head: { sha: `h${number}`, files: {} },
        })

        yield* f.release(gate)

        yield* until(f.client.WatchThreadPullRequests().pipe(listValues), (listed) =>
          listed.some(
            ({ threadId, state }) => threadId === thread.id && Predicate.isTagged(state, "Open"),
          ),
        )

        return { pr, threadId: thread.id }
      })

      const merge = (pr: FakePullRequest) =>
        Effect.sync(() => pr.edit({ state: "MERGED" })).pipe(
          Effect.andThen(f.client.ListPullRequests()),
        )

      const written = yield* onPullRequest("written", 7)
      yield* merge(written.pr)
      yield* settledWhen(f.client, (ids) => ids.includes(written.threadId))

      yield* f.send(written.threadId, "hold:again")
      yield* settledWhen(f.client, (ids) => !ids.includes(written.threadId))
      yield* f.release("again")
      yield* f.transcript(written.threadId, settled(2))

      const steered = yield* onPullRequest("steered", 8)
      yield* f.send(steered.threadId, "hold:late")
      yield* f.transcript(steered.threadId, holding)
      yield* merge(steered.pr)
      yield* f.client.Steer({
        threadId: steered.threadId,
        message: "Also this",
        images: [],
      })
      yield* f.release("late")
      yield* f.transcript(steered.threadId, settled(2))

      const broughtBack = yield* onPullRequest("brought-back", 9)
      yield* merge(broughtBack.pr)
      yield* settledWhen(f.client, (ids) => ids.includes(broughtBack.threadId))

      const settledAfterRestart = Effect.gen(function* () {
        const restarted = yield* f.restart
        yield* restarted.ListPullRequests()

        const merged = yield* until(
          restarted.WatchThreadPullRequests().pipe(listValues),
          (listed) =>
            listed.length === 3 && listed.every(({ state }) => Predicate.isTagged(state, "Merged")),
        )

        const ids = yield* until(watchSettledIds(restarted))

        return { client: restarted, merged, ids }
      })

      const restarted = yield* settledAfterRestart
      assert.deepStrictEqual(restarted.ids, [broughtBack.threadId])

      assert.sameDeepMembers(
        restarted.merged.map(({ threadId, ref, url }) => ({ threadId, number: ref.number, url })),
        [written, steered, broughtBack].map(({ threadId, pr }) => ({
          threadId,
          number: pr.number,
          url: pr.url,
        })),
      )

      yield* restarted.client.BringBackThread({ threadId: broughtBack.threadId })
      assert.deepStrictEqual((yield* settledAfterRestart).ids, [])
    }),
)

const notWorking = (
  f: Pick<Effect.Success<typeof threadServicesFixture>, "transcripts">,
  threadId: string,
) =>
  until(
    Stream.zipLatest(f.transcripts.running, f.transcripts.backgrounded),
    ([running, backgrounded]) => !running.has(threadId) && !backgrounded.has(threadId),
  )

const threadEndedWith = Effect.fnUntraced(function* (
  f: Effect.Success<typeof threadServicesFixture>,
  ending: TurnEnding,
) {
  const thread = yield* f.create()
  const turn = yield* f.started

  yield* turn.emit(
    TurnEnded.make({ turnId: turn.turnId, ended: { at: yield* DateTime.now, ending } }),
  )
  yield* f.transcript(thread.id, ({ turns }) => Predicate.isNotNullish(turns[0]?.ended))

  return thread
})

const settledAt = /UPDATE\s+thread\s+SET\s+settled_at\b/

const settleGate = Effect.gen(function* () {
  const held = yield* Deferred.make<void>()
  const release = yield* Deferred.make<void>()
  const writes = yield* Ref.make(0)

  yield* Effect.addFinalizer(() => Deferred.succeed(release, undefined).pipe(Effect.asVoid))

  const f = yield* threadServicesFixture.pipe(
    Effect.provideService(SqlStepGate, {
      statement: settledAt,
      held,
      release,
      writes,
    }),
  )

  const thread = yield* threadEndedWith(f, TurnDone.make({}))
  yield* notWorking(f, thread.id)

  const recorded = until(f.threads.settledByHand, (moments) => moments.has(thread.id))

  return { f, thread, held, release, writes, recorded }
})

it.live(
  "interrupting Settle after its row commits still lists the Thread once its Turn has ended, and settling again works",
  () =>
    Effect.gen(function* () {
      const { f, thread, held, release, recorded } = yield* settleGate
      const settling = yield* Effect.forkChild(f.threads.settle(thread.id, noneSettled))

      yield* Deferred.await(held)

      const interrupting = yield* Fiber.interrupt(settling).pipe(
        Effect.forkChild({ startImmediately: true }),
      )

      yield* Deferred.succeed(release, undefined)
      yield* Fiber.join(interrupting)

      const exit = yield* Fiber.await(settling)

      assert.isTrue(Exit.hasInterrupts(exit))
      yield* recorded
      yield* notWorking(f, thread.id)

      const [row] = yield* f.sql<{ readonly at: string | null }>`
        SELECT settled_at AS at FROM thread WHERE id = ${thread.id}
      `

      assert.isString(row?.at)
      yield* f.threads.settle(thread.id, noneSettled)
      yield* recorded
    }),
)

it.live("a second Settle waits while the first still holds the Thread", () =>
  Effect.gen(function* () {
    const { f, thread, held, release, writes } = yield* settleGate
    const first = yield* Effect.forkChild(f.threads.settle(thread.id, noneSettled))

    yield* Deferred.await(held)

    const second = yield* Effect.forkChild(f.threads.settle(thread.id, noneSettled), {
      startImmediately: true,
    })

    yield* Effect.yieldNow
    assert.strictEqual(yield* Ref.get(writes), 1)
    yield* Deferred.succeed(release, undefined)
    yield* Fiber.join(first)
    yield* Fiber.join(second)
    assert.strictEqual(yield* Ref.get(writes), 2)
  }),
)
