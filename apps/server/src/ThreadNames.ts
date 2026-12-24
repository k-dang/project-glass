import { Context, Effect, FileSystem, Layer, Option, Schema } from "effect"
import { AgentRunners } from "./agentRunners"
import { Deadlines } from "./ServerConfig"
import { warn } from "./diagnosticLog"

const MODEL = "claude-haiku-5-5"

const REQUEST_LIMIT = 4000

const instructions = `You name a coding agent's work from the user's request. Answer with a title and a git branch name.
The title says what the work does in two to six plain words, in sentence case with no type prefix and no full stop, like Fix the login error or Add search to the sidebar.
The branch name is short: a type prefix (feat, fix, refactor, perf, test, docs or chore), a slash, then two to five lowercase words joined by hyphens, like fix/login-error or feat/add-search.`

export const ThreadNameAnswer = Schema.Struct({ title: Schema.String, branch: Schema.String })

export type ThreadNameAnswer = typeof ThreadNameAnswer.Type

export const placeholderBranch = (id: string) => `agent/${id.slice(0, 8)}`

export const firstFreeBranch = (branch: string, taken: ReadonlyArray<string>) =>
  Option.fromUndefinedOr(
    [branch, ...Array.from({ length: 8 }, (_, index) => `${branch}-${index + 2}`)].find(
      (candidate) => !taken.includes(candidate),
    ),
  )

const titleOf = (raw: string): Option.Option<string> => {
  const title = raw
    .trim()
    .replace(/\s+/g, " ")
    .slice(0, 60)
    .replace(/[\s.]+$/, "")

  return title === "" ? Option.none() : Option.some(title)
}

const branchNameOf = (raw: string): Option.Option<string> => {
  const name = raw
    .toLowerCase()
    .replace(/[^a-z0-9/-]+/g, "-")
    .split("/")
    .map((part) => part.replace(/-+/g, "-").replace(/^-|-$/g, ""))
    .filter((part) => part !== "")
    .join("/")
    .slice(0, 60)
    .replace(/[/-]+$/, "")

  return name === "" ? Option.none() : Option.some(name)
}

export class ThreadNames extends Context.Service<
  ThreadNames,
  {
    readonly suggest: (request: string) => Effect.Effect<Option.Option<ThreadNameAnswer>>
  }
>()("@glass/server/ThreadNames") {
  static readonly layer = Layer.effect(
    ThreadNames,
    Effect.gen(function* () {
      const runners = yield* AgentRunners
      const fs = yield* FileSystem.FileSystem
      const deadlines = yield* Deadlines

      const suggest = Effect.fn("ThreadNames.suggest")(
        function* (request: string) {
          const runner = yield* runners.select({
            harness: "claude-code",
            model: MODEL,
            effort: null,
          })

          const { title, branch } = yield* runner.run({
            subject: "Thread name",
            instructions,
            prompt: `<request>\n${request.slice(0, REQUEST_LIMIT)}\n</request>\n\nDon't do this work. Only name it.`,
            answer: ThreadNameAnswer,
            tools: "none",
            checkout: yield* fs.makeTempDirectoryScoped({ prefix: "glass-thread-name-" }),
          })

          return Option.all({ title: titleOf(title), branch: branchNameOf(branch) })
        },
        (named) =>
          named.pipe(
            Effect.scoped,
            Effect.timeout(deadlines.threadNameMs),
            Effect.catchCause((cause) =>
              warn("Couldn't name a Thread", cause).pipe(Effect.as(Option.none())),
            ),
          ),
      )

      return ThreadNames.of({ suggest })
    }),
  )
}
