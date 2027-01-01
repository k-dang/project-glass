import type { FileContents, PullRequestRef, Revision, RevisionSide } from "@glass/contracts"
import type { FileDiffLoadedFiles, FileDiffMetadata } from "@pierre/diffs"
import { Cause, Data, Effect, Exit, Match, Option } from "effect"
import { useState } from "react"
import { Backend, useBackendRuntime } from "./backend"
import { type SinceLook, withoutChanges } from "./sinceLooked"
import { describeError, type Problem, unexpectedProblem } from "./problems"

class Unreadable extends Data.TaggedError("Unreadable")<{ readonly detail: string }> {}

interface Load {
  readonly revision: Revision
  readonly problem: Problem | null
}

export function useFullFiles(
  pullRequest: PullRequestRef,
  revision: Revision,
  narrowed: SinceLook | null,
) {
  const backendRuntime = useBackendRuntime()
  const [last, setLast] = useState<Load | null>(null)

  const loadDiffFiles = async (fileDiff: FileDiffMetadata): Promise<FileDiffLoadedFiles> => {
    const read = (side: RevisionSide, path: string) =>
      Backend.use((backend) => backend.GetFileContents({ pullRequest, revision, side, path })).pipe(
        Effect.mapError((error) => new Unreadable({ detail: describeError(error).detail })),
        Effect.flatMap(
          Match.type<FileContents>().pipe(
            Match.tagsExhaustive({
              TextFile: ({ text }) => Effect.succeed({ name: path, contents: text }),
              BinaryFile: () =>
                Effect.fail(new Unreadable({ detail: "GitHub reports it as a binary file." })),
              FileTooLarge: () =>
                Effect.fail(new Unreadable({ detail: "It's too large to show in full." })),
            }),
          ),
        ),
      )

    const load: Load = { revision, problem: null }
    setLast(load)

    const oldName = fileDiff.prevName ?? fileDiff.name
    const newFile = read("head", fileDiff.name)

    const patchStartsAtBase = narrowed === null || narrowed.unclear.has(fileDiff.name)

    const exit = await backendRuntime.runPromiseExit(
      patchStartsAtBase
        ? Effect.all({ oldFile: read("base", oldName), newFile }, { concurrency: "unbounded" })
        : Effect.map(newFile, (file) => ({
            oldFile: { name: oldName, contents: withoutChanges(file.contents, fileDiff) },
            newFile: file,
          })),
    )

    if (Exit.isSuccess(exit)) return exit.value

    const detail = Option.match(Cause.findErrorOption(exit.cause), {
      onSome: (error) => error.detail,
      onNone: () => unexpectedProblem.detail,
    })

    const problem = { title: `Couldn't expand ${fileDiff.name}`, detail }
    setLast((current) => (current === load ? { revision, problem } : current))

    throw Cause.squash(exit.cause)
  }

  return {
    loadDiffFiles,
    problem: last?.revision === revision ? last.problem : null,
  }
}
