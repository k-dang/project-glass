import {
  Compared,
  Comparing,
  CompareFailed,
  NeverLooked,
  type PullRequestRef,
  referenceKey,
  repositoryKey,
  Revision,
  type SinceLooked,
} from "@glass/contracts"
import { Array as Arr, Context, Effect, Fiber, FileSystem, Layer, Option, Stream } from "effect"
import { join } from "node:path"
import { ActivityLog } from "./ActivityLog"
import { authenticatedEnv, fetchCommits } from "./checkoutGit"
import { warn } from "./diagnosticLog"
import { Git } from "./git"
import { diffOptions, readDiff } from "./gitDiff"
import { GitHubAuth } from "./github/GitHubAuth"
import { GitHubClient } from "./github/GitHubClient"
import { BackgroundGitHubRequest } from "./github/GitHubRequestPolicy"
import { type Mirror, type MirroredPullRequest, PullRequestMirror } from "./PullRequestMirror"
import { Deadlines, ServerConfig } from "./ServerConfig"
import { withUnit } from "./wideEvents"
import { WriteLock } from "./writeLock"

const comparisonLock = WriteLock.keyed("SinceLastLook.repository")

const SHOWS_COMPARING_AFTER = "1 second"

interface ReplayedLook {
  readonly tree: string
  readonly conflicted: ReadonlySet<string>
}

const readReplay = (output: string): ReplayedLook => {
  const [tree = "", ...conflicted] = output.split("\0").filter((field) => field !== "")

  return { tree, conflicted: new Set(conflicted) }
}

export class SinceLastLook extends Context.Service<
  SinceLastLook,
  {
    readonly watch: (pullRequest: PullRequestRef, revision: Revision) => Stream.Stream<SinceLooked>
  }
>()("@glass/server/SinceLastLook") {
  static readonly layer = Layer.effect(
    SinceLastLook,
    Effect.gen(function* () {
      const config = yield* ServerConfig
      const deadlines = yield* Deadlines
      const auth = yield* GitHubAuth
      const github = yield* GitHubClient
      const activity = yield* ActivityLog
      const mirror = yield* PullRequestMirror
      const fs = yield* FileSystem.FileSystem
      const git = yield* Git

      const storeOf = (pullRequest: PullRequestRef) =>
        join(config.dataDirectory, "comparisons", `${repositoryKey(pullRequest)}.git`)

      const heldMergeBases = Effect.fnUntraced(function* (store: string) {
        if (!(yield* fs.exists(store))) return new Map<string, string>()

        const refs = yield* git.isolated(
          ["--git-dir", store, "for-each-ref", "--format=%(refname) %(objectname)", "refs/commits"],
          {},
        )

        return new Map(
          Array.from(
            refs.matchAll(/^refs\/commits\/(\w+)\/base (\w+)$/gm),
            ([, head = "", mergeBase = ""]) => [head, mergeBase],
          ),
        )
      })

      const fetchMissing = Effect.fnUntraced(function* (
        pullRequest: PullRequestRef,
        store: string,
        [seen, current]: readonly [Revision, Revision],
        env: Record<string, string>,
      ) {
        const held = yield* heldMergeBases(store)

        const mergeBaseOf = ({ base, head }: Revision) => {
          const known = held.get(head)

          return known === undefined
            ? github.mergeBase(pullRequest, base, head)
            : Effect.succeed(known)
        }

        const mergeBases = yield* Effect.all([mergeBaseOf(seen), mergeBaseOf(current)], {
          concurrency: "unbounded",
        })

        const missing = Arr.zip([seen.head, current.head], mergeBases).flatMap(
          ([head, mergeBase]) =>
            held.has(head)
              ? []
              : [`${mergeBase}:refs/commits/${head}/base`, `${head}:refs/commits/${head}/head`],
        )

        if (missing.length > 0) {
          const url = `${config.gitRemote}/${repositoryKey(pullRequest)}.git`

          yield* fetchCommits(git, fs, store, url, missing, env)
        }

        return mergeBases
      })

      const replay = Effect.fnUntraced(function* (
        store: string,
        [seenBase, base]: readonly [string, string],
        seenHead: string,
        env: Record<string, string>,
      ) {
        if (seenBase === base) return { tree: seenHead, conflicted: new Set<string>() }

        const output = yield* git
          .isolatedUntrimmed(
            [
              "--git-dir",
              store,
              "merge-tree",
              "--write-tree",
              "-z",
              "--name-only",
              "--no-messages",
              `--merge-base=${seenBase}`,
              base,
              seenHead,
            ],
            env,
          )
          .pipe(
            Effect.catchIf(
              ({ code }) => code === 1,
              ({ stdout }) => Effect.succeed(stdout),
            ),
          )

        return readReplay(output)
      })

      const compare = Effect.fn("SinceLastLook.compare")(
        function* (pullRequest: PullRequestRef, seen: Revision, current: Revision) {
          const store = storeOf(pullRequest)
          const { token } = yield* auth.resolveToken
          const env = authenticatedEnv(token)
          const [seenBase, base] = yield* fetchMissing(pullRequest, store, [seen, current], env)
          const { tree, conflicted } = yield* replay(store, [seenBase, base], seen.head, env)

          const diff = yield* git.isolatedUntrimmed(
            ["--git-dir", store, "diff", ...diffOptions, tree, current.head, "--"],
            env,
          )

          const files = yield* Effect.fromResult(readDiff(diff))

          return {
            files: files.filter(({ path }) => !conflicted.has(path)),
            unclearPaths: [...conflicted],
            baseMoved: seenBase !== base,
          }
        },
        (effect, pullRequest) =>
          effect.pipe(
            Effect.timeout(deadlines.checkoutMs),
            Effect.tapError((cause) =>
              warn("Couldn't compare a PR with what you last looked at", cause),
            ),
            (run) => comparisonLock.exclusive(repositoryKey(pullRequest), run),
          ),
      )

      const lastLook = Effect.fnUntraced(function* (pullRequest: PullRequestRef, head: string) {
        const { login } = yield* github.knownViewer

        return yield* activity.lastLook(login, pullRequest, head)
      })

      const watch = (pullRequest: PullRequestRef, revision: Revision) =>
        Stream.unwrap(
          Effect.gen(function* () {
            const look = yield* lastLook(pullRequest, revision.head).pipe(
              Effect.orElseSucceed(() => Option.none()),
            )

            if (Option.isNone(look)) return Stream.succeed(NeverLooked.make({}))

            const { lookedAt, lookedAtThisRevision, revision: seen } = look.value

            const comparing = yield* compare(pullRequest, seen, revision).pipe(
              Effect.match({
                onSuccess: (compared): SinceLooked =>
                  new Compared({ lookedAt, lookedAtThisRevision, ...compared }),
                onFailure: (): SinceLooked => CompareFailed.make({ lookedAt }),
              }),
              Effect.forkScoped,
            )

            const compared = Fiber.join(comparing)
            const soon = yield* compared.pipe(Effect.timeoutOption(SHOWS_COMPARING_AFTER))

            return Option.match(soon, {
              onSome: (result) => Stream.succeed(result),
              onNone: () =>
                Stream.make<[SinceLooked]>(Comparing.make({ lookedAt })).pipe(
                  Stream.concat(Stream.fromEffect(compared)),
                ),
            })
          }),
        )

      const prepared = new Set<string>()

      const prepare = Effect.fnUntraced(function* ({ ref, baseBranch, head }: MirroredPullRequest) {
        const key = `${referenceKey(ref)}@${head}`

        if (baseBranch === null || prepared.has(key)) return

        prepared.add(key)

        const look = yield* lastLook(ref, head)

        if (Option.isNone(look)) return

        const held = yield* heldMergeBases(storeOf(ref))

        if (held.has(head) && held.has(look.value.revision.head)) return

        yield* compare(ref, look.value.revision, new Revision({ base: baseBranch, head })).pipe(
          withUnit("SinceLastLook.prepare", { pr: referenceKey(ref), head }),
        )
      })

      const prepareTouched = Effect.fnUntraced(function* (latest: Mirror) {
        const touched = new Set(
          (yield* activity.touchedPullRequests(latest.viewer)).map(referenceKey),
        )

        const pullRequests = latest.repositories
          .flatMap((repository) => repository.pullRequests)
          .filter(({ ref }) => touched.has(referenceKey(ref)))

        yield* Effect.forEach(pullRequests, (pr) => prepare(pr).pipe(Effect.ignore), {
          concurrency: 1,
          discard: true,
        })
      })

      yield* mirror.changes.pipe(
        Stream.runForEach((latest) =>
          latest === undefined ? Effect.void : prepareTouched(latest).pipe(Effect.ignore),
        ),
        Effect.provideService(BackgroundGitHubRequest, true),
        Effect.forkScoped,
      )

      return SinceLastLook.of({ watch })
    }),
  )
}
