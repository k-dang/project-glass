import { cn } from "cn"
import { RegistryContext, useAtom, useAtomValue } from "@effect/atom-react"
import { type MessageInput, nothingUnsent, repositoryKey } from "@glass/contracts"
import { useNavigate, useRouter } from "@tanstack/react-router"
import { Exit } from "effect"
import { Atom } from "effect/reactivity"
import { LoaderCircle } from "lucide-react"
import { useContext, useEffect, useRef, useState } from "react"
import { flushSync } from "react-dom"
import { MessageGroup } from "@/components/ui/message"
import { Trace, TraceIcon, TraceLine, TraceTitle } from "@/components/ui/trace"
import {
  newThreadWrittenAtom,
  createThread,
  newThreadCommandsAtom,
  newThreadFilesAtom,
  noCommands,
  noFiles,
  placeKey,
} from "./threadsArea"
import { threadColumn } from "./threadColumn"
import { DitherGlow } from "./DitherGlow"
import { ThreadFrame } from "./ThreadFrame"
import { UserMessage } from "./UserMessage"
import { MessageBox } from "./MessageBox"
import { type Problem, problemOf } from "./problems"
import { type Setup, ThreadSetup } from "./ThreadSetup"

const unlisted = Atom.make(noCommands)

const unlistedFiles = Atom.make(noFiles)

export function NewThread(props: { repository: string | undefined }) {
  const navigate = useNavigate()
  const visit = useRevisits()

  return (
    <ThreadSetup
      repository={props.repository}
      onRepositoryChange={(repository) =>
        void navigate({ to: "/threads/new", search: { repository } })
      }
      resetKey={visit}
    >
      {(setup) => <Draft setup={setup} />}
    </ThreadSetup>
  )
}

function useRevisits() {
  const router = useRouter()
  const [revisits, setRevisits] = useState(0)

  useEffect(
    () =>
      router.subscribe("onBeforeNavigate", ({ hrefChanged }) => {
        if (!hrefChanged) setRevisits((count) => count + 1)
      }),
    [router],
  )

  return revisits
}

function Draft(props: { setup: Setup }) {
  const { where, repository, baseBranch, input } = props.setup
  const navigate = useNavigate()
  const [written, setWritten] = useAtom(newThreadWrittenAtom)
  const composed = written ?? nothingUnsent
  const key = repository === undefined ? undefined : repositoryKey(repository)
  const registry = useContext(RegistryContext)

  const commands = useAtomValue(
    repository === undefined
      ? unlisted
      : newThreadCommandsAtom(
          props.setup.harness,
          placeKey(where.place),
          repository,
          props.setup.skills,
        ),
  )

  const files = useAtomValue(
    repository === undefined || baseBranch === null
      ? unlistedFiles
      : newThreadFilesAtom(placeKey(where.place), repository, baseBranch),
  )

  const [starting, setStarting] = useState<
    (MessageInput & { readonly key: string; readonly baseBranch: string }) | null
  >(null)

  const [failed, setFailed] = useState<Problem | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)

  const send = async (message: MessageInput) => {
    if (input === null) return false

    setFailed(null)

    await document.startViewTransition({
      types: ["start-thread"],
      update: () =>
        flushSync(() =>
          setStarting({
            ...message,
            key: repositoryKey(input.repository),
            baseBranch: input.baseBranch,
          }),
        ),
    }).updateCallbackDone

    const exit = await createThread(registry, { ...input, ...message })

    if (Exit.isFailure(exit)) {
      setStarting(null)
      setFailed(problemOf(exit.cause))
    } else if (heading.current !== null)
      void navigate({
        to: "/threads/$threadId",
        params: { threadId: exit.value.id },
        viewTransition: { types: ["start-thread"] },
      })

    return Exit.isSuccess(exit)
  }

  return (
    <ThreadFrame
      label="New Thread"
      className="[&_[data-slot=input-group]]:bg-card [&_[data-slot=input-group]]:[view-transition-name:new-thread-composer]"
      heading={
        <h1 ref={heading} className="truncate font-medium">
          {starting === null ? "New Thread" : "Starting Thread…"}
        </h1>
      }
      details={null}
    >
      {starting === null ? (
        <>
          <DitherGlow className="absolute inset-0 -z-10" />
          <div className="flex flex-1 flex-col items-center justify-end gap-2 px-6 pb-4 text-center">
            <h2 className="text-2xl font-semibold tracking-tight">What should we work on?</h2>
            <p className="max-w-md text-sm text-muted-foreground">{where.describe(key)}</p>
          </div>
        </>
      ) : (
        <div className="flex-1 overflow-y-auto px-6 py-4">
          <MessageGroup
            className={cn(threadColumn, "gap-4 [view-transition-name:new-thread-start]")}
          >
            <UserMessage message={starting.message} images={starting.images} />
            <Trace>
              <TraceLine status="running">
                <TraceIcon>
                  <LoaderCircle className="animate-spin" />
                </TraceIcon>
                <TraceTitle>{where.starting(starting.key, starting.baseBranch)}</TraceTitle>
              </TraceLine>
            </Trace>
          </MessageGroup>
        </div>
      )}
      <MessageBox
        composed={composed}
        setComposed={(update) => setWritten(update(composed))}
        label="Message"
        placeholder="What should the agent do?"
        blocked={starting !== null || props.setup.blocked}
        problem={failed ?? props.setup.problem}
        send={send}
        steer={null}
        beam
        recall={null}
        onStop={null}
        commands={commands}
        files={files}
        pickers={props.setup.pickers}
      >
        {starting === null && (
          <div className="flex min-w-0 flex-wrap items-center gap-1 [view-transition-name:new-thread-options] [&>button]:min-w-0">
            {props.setup.chips}
          </div>
        )}
      </MessageBox>
      {starting === null && <div className="flex-1" />}
    </ThreadFrame>
  )
}
