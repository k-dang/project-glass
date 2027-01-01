import type { FileContents, PullRequestRef, Revision, RevisionSide } from "@glass/contracts"
import type { FileDiffContentsLoader, FileDiffLoadedFiles, FileDiffMetadata } from "@pierre/diffs"
import { Cause, Data, Effect, Exit, Match, Option } from "effect"
import { useState } from "react"
import { Backend, useBackendRuntime } from "./backend"
import { withoutChanges } from "./sinceLooked"
import { describeError, type Problem, unexpectedProblem } from "./problems"

class Unreadable extends Data.TaggedError("Unreadable")<{ readonly detail: string }> {}

type ReadFile = (
  side: RevisionSide,
  path: string,
) => Effect.Effect<{ readonly name: string; readonly contents: string }, Unreadable, Backend>

interface Load {
  readonly revision: Revision
  readonly problem: Problem | null
}

export function useFullFiles(pullRequest: PullRequestRef, revision: Revision) {
  const backendRuntime = useBackendRuntime()
  const [last, setLast] = useState<Load | null>(null)

  const loadWith = async (
    fileDiff: FileDiffMetadata,
    files: (read: ReadFile) => Effect.Effect<FileDiffLoadedFiles, Unreadable, Backend>,
  ): Promise<FileDiffLoadedFiles> => {
    const read: ReadFile = (side, path) =>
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

    const exit = await backendRuntime.runPromiseExit(files(read))

    if (Exit.isSuccess(exit)) return exit.value

    const detail = Option.match(Cause.findErrorOption(exit.cause), {
      onSome: (error) => error.detail,
      onNone: () => unexpectedProblem.detail,
    })

    const problem = { title: `Couldn't expand ${fileDiff.name}`, detail }
    setLast((current) => (current === load ? { revision, problem } : current))

    throw Cause.squash(exit.cause)
  }

  const loadDiffFiles: FileDiffContentsLoader = (fileDiff) =>
    loadWith(fileDiff, (read) =>
      Effect.all(
        {
          oldFile: read("base", fileDiff.prevName ?? fileDiff.name),
          newFile: read("head", fileDiff.name),
        },
        { concurrency: "unbounded" },
      ),
    )

  const loadSinceLooked: FileDiffContentsLoader = (fileDiff) =>
    loadWith(fileDiff, (read) =>
      read("head", fileDiff.name).pipe(
        Effect.map((newFile) => ({
          oldFile: {
            name: fileDiff.prevName ?? fileDiff.name,
            contents: withoutChanges(newFile.contents, fileDiff),
          },
          newFile,
        })),
      ),
    )

  return {
    loadDiffFiles,
    loadSinceLooked,
    problem: last?.revision === revision ? last.problem : null,
  }
}
