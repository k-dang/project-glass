import { Effect, Fiber, FileSystem, flow, Result, Schema, Stream } from "effect"
import { ChildProcessSpawner } from "effect/process"
import { isAbsolute } from "node:path"
import { fileIn } from "./agentHost/FolderFiles"
import { decodeCall, type ToolOptions, toolParameters, type ToolReply } from "./agentHost/hostTool"
import { warn } from "./diagnosticLog"
import { isolatedGitEnv } from "./gitEnv"
import { launchCommand } from "./processes"

const MAX_FILE_BYTES = 5_000_000

const MAX_LINES = 2000

const MAX_ANSWER = 60_000

const Argument = Schema.String.check(
  Schema.isNonEmpty(),
  Schema.isMaxLength(500),
  Schema.makeFilter((text) => !/[\0\r\n]/.test(text) || "Expected one line of text"),
)

// WARNING: Git opens an absolute path, and a network one makes Windows sign in to that host.
const Glob = Argument.check(
  Schema.makeFilter(
    (glob) =>
      (!isAbsolute(glob) && !/^[a-z]:/i.test(glob)) || "Expected a glob from the checkout root",
  ),
)

const within = (glob: string | null) => ["--", ...(glob === null ? [] : [`:(glob)${glob}`])]

const refused = (text: string): ToolReply => ({ accepted: false, text })

const answered = (text: string): ToolReply => ({ accepted: true, text })

const wholeLines = (text: string) => {
  if (text.length <= MAX_ANSWER) return text
  const end = text.lastIndexOf("\n", MAX_ANSWER)

  return text.slice(0, end > 0 ? end : MAX_ANSWER)
}

const checkoutTool = <A, Key extends string>({
  input,
  descriptions,
  reply,
  ...tool
}: ToolOptions<A, Key, Effect.Effect<ToolReply>>) => ({
  ...tool,
  parameters: toolParameters(input, descriptions),
  reply: flow(
    decodeCall(input),
    Result.match({ onFailure: (refusal) => Effect.succeed(refusal), onSuccess: reply }),
  ),
})

export const checkoutTools = Effect.fnUntraced(function* (checkout: string) {
  const fs = yield* FileSystem.FileSystem
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner

  const git = (args: ReadonlyArray<string>, nothing: string) =>
    Effect.gen(function* () {
      const child = yield* spawner.spawn(
        launchCommand("git", args, {
          cwd: checkout,
          env: { ...isolatedGitEnv(), GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0" },
          extendEnv: false,
          stdin: "ignore",
        }),
      )

      const errors = yield* child.stderr.pipe(
        Stream.decodeText(),
        Stream.mkString,
        Effect.forkScoped,
      )

      let output = ""

      yield* child.stdout.pipe(
        Stream.decodeText(),
        Stream.takeUntil((chunk) => (output += chunk).length > MAX_ANSWER),
        Stream.runDrain,
      )

      if (output.length > MAX_ANSWER)
        return answered(`${wholeLines(output)}\n… (more matches left out: narrow it down)`)

      if (output !== "") return answered(output.trimEnd())

      const stderr = yield* Fiber.join(errors)
      const code = yield* child.exitCode

      return code <= 1 && stderr === "" ? answered(nothing) : refused(stderr.trim())
    }).pipe(
      Effect.scoped,
      Effect.tapError((cause) => warn("Couldn't search the checkout", cause)),
      Effect.orElseSucceed(() => refused("Glass couldn't search the checkout.")),
    )

  return [
    checkoutTool({
      name: "read_file",
      description: "Read a text file of the checkout. Each line comes after its number and a tab.",
      input: Schema.Struct({
        path: Argument,
        offset: Schema.NullOr(Schema.Int.check(Schema.isGreaterThan(0))),
        limit: Schema.NullOr(
          Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: MAX_LINES })),
        ),
      }),
      descriptions: {
        path: "The file's path relative to the checkout root.",
        offset: "The first line to read, counted from 1, or null for the start.",
        limit: `How many lines to read, or null for ${MAX_LINES}.`,
      },
      reply: ({ path, offset, limit }) =>
        Effect.gen(function* () {
          const { file, size } = yield* fileIn(fs, checkout, path)

          if (size > MAX_FILE_BYTES)
            return refused(`${path} is too large to read. Use search_files on it.`)

          const text = yield* fs.readFileString(file)

          if (text.includes("\0")) return refused(`${path} is not a text file.`)

          const first = offset ?? 1
          const lines = text.replace(/\r?\n$/, "").split(/\r?\n/)

          if (first > lines.length) return refused(`${path} has only ${lines.length} lines.`)

          const asked = lines
            .slice(first - 1, first - 1 + (limit ?? MAX_LINES))
            .map((line, index) => `${first + index}\t${line}`)
            .join("\n")

          const shown = wholeLines(asked)
          const cut = shown.length < asked.length && asked[shown.length] !== "\n"
          const left = lines.length - (first - 1 + shown.split("\n").length)

          return answered(
            [
              shown,
              ...(cut ? [`… (line ${first} is too long: the rest of it is left out)`] : []),
              ...(left > 0 ? [`… (${left} more lines)`] : []),
            ].join("\n"),
          )
        }).pipe(
          Effect.catch((problem) =>
            Effect.succeed(
              refused(
                problem === "outside"
                  ? `${path} is outside the checkout.`
                  : `There is no file ${path} in the checkout.`,
              ),
            ),
          ),
        ),
    }),
    checkoutTool({
      name: "search_files",
      description:
        "Search the text of the checkout's files. Answers with path:line:text for each matching line.",
      input: Schema.Struct({ pattern: Argument, glob: Schema.NullOr(Glob) }),
      descriptions: {
        pattern: "A POSIX extended regular expression.",
        glob: "Only search these files: a folder, or a glob from the checkout root such as src/**/*.ts. Null searches all of them.",
      },
      reply: ({ pattern, glob }) =>
        git(
          ["grep", "--line-number", "-I", "--extended-regexp", "-e", pattern, ...within(glob)],
          "Nothing matches.",
        ),
    }),
    checkoutTool({
      name: "list_files",
      description: "List the paths of the checkout's files.",
      input: Schema.Struct({ glob: Schema.NullOr(Glob) }),
      descriptions: {
        glob: "Only list these files: a folder, or a glob from the checkout root such as src/**/*.ts. Null lists all of them.",
      },
      reply: ({ glob }) => git(["ls-files", ...within(glob)], "No file matches."),
    }),
  ]
})
