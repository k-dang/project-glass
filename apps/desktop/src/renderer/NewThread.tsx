import { cn } from "cn"
import { RegistryContext, useAtomValue } from "@effect/atom-react"
import { type MessageInput, repositoryKey } from "@glass/contracts"
import { useNavigate, useRouter } from "@tanstack/react-router"
import { Data, Exit } from "effect"
import { LoaderCircle, Network } from "lucide-react"
import { useContext, useEffect, useState } from "react"
import { flushSync } from "react-dom"
import { Toggle } from "@/components/ui/toggle"
import { SwarmDraft } from "./SwarmDraft"
import { MessageGroup } from "@/components/ui/message"
import { toast } from "@/components/ui/toast"
import { Trace, TraceIcon, TraceLine, TraceTitle } from "@/components/ui/trace"
import { createThread, newThreadCommandsAtom, unlistedCommands, placeKey } from "./threadsArea"
import { threadColumn } from "./threadColumn"
import { DitherGlow } from "./DitherGlow"
import { ThreadFrame } from "./ThreadFrame"
import { UserMessage } from "./UserMessage"
import { MessageBox } from "./MessageBox"
import { newThreadComposer, useLeft, usePersistedComposer } from "./composer"
import { type Problem, problemOf } from "./problems"
import { type Setup, ThreadSetup } from "./ThreadSetup"
import { startViewTransition } from "./viewTransition"

export function NewThread(props: { repository: string | undefined }) {
  const navigate = useNavigate()
  const visit = useRevisits()
  const [swarm, setSwarm] = useState(false)

  const mode = (
    <Toggle
      size="sm"
      pressed={swarm}
      onPressedChange={setSwarm}
      className="text-muted-foreground aria-pressed:text-foreground"
    >
      <Network aria-hidden />
      Swarm
    </Toggle>
  )

  return (
    <ThreadSetup
      renderSwarm={swarm ? (setup) => <SwarmDraft setup={setup} mode={mode} /> : undefined}
      repository={props.repository}
      onRepositoryChange={(repository) =>
        void navigate({ to: "/threads/new", search: { repository } })
      }
      resetKey={visit}
    >
      {(setup) => <Draft setup={setup} mode={mode} />}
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

type Start = Data.TaggedEnum<{
  Draft: {}
  Failed: { readonly problem: Problem }
  Starting: { readonly sent: MessageInput; readonly key: string; readonly baseBranch: string }
}>

const Start = Data.taggedEnum<Start>()

const drafting = Start.Draft()

function Draft(props: { setup: Setup; mode: React.ReactNode }) {
  const { where, repository, baseBranch, input } = props.setup
  const navigate = useNavigate()
  const [composed, setComposed] = usePersistedComposer(newThreadComposer)
  const key = repository === undefined ? undefined : repositoryKey(repository)
  const registry = useContext(RegistryContext)

  const commands = useAtomValue(
    repository === undefined
      ? unlistedCommands
      : newThreadCommandsAtom(
          props.setup.harness,
          placeKey(where.place),
          repository,
          props.setup.skills,
        ),
  )

  const [start, setStart] = useState<Start>(drafting)
  const left = useLeft()

  const send = async (message: MessageInput) => {
    if (input === null) return false

    await startViewTransition({
      types: ["start-thread"],
      update: () =>
        flushSync(() =>
          setStart(
            Start.Starting({
              sent: message,
              key: repositoryKey(input.repository),
              baseBranch: input.baseBranch,
            }),
          ),
        ),
    }).updateCallbackDone

    const exit = await createThread(registry, { ...input, ...message })

    if (Exit.isFailure(exit)) {
      const problem = problemOf(exit.cause)

      if (left.current)
        toast({
          type: "error",
          title: "Couldn't start the Thread",
          description: problem.detail,
        })
      else setStart(Start.Failed({ problem }))
    } else if (!left.current)
      startViewTransition({
        types: ["start-thread"],
        update: () => navigate({ to: "/threads/$threadId", params: { threadId: exit.value.id } }),
      })

    return Exit.isSuccess(exit)
  }

  const starting = Start.$is("Starting")(start) ? start : null

  return (
    <ThreadFrame
      label="New Thread"
      className="[&_[data-slot=input-group]]:bg-card [&_[data-slot=input-group]]:[view-transition-name:new-thread-composer]"
      heading={
        <h1 className="truncate font-medium">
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
            <UserMessage message={starting.sent.message} images={starting.sent.images} />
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
        setComposed={setComposed}
        label="Message"
        placeholder="What should the agent do?"
        blocked={starting !== null || props.setup.blocked}
        problem={(Start.$is("Failed")(start) ? start.problem : null) ?? props.setup.problem}
        send={send}
        steer={null}
        beam
        recall={null}
        onStop={null}
        commands={commands}
        fileSource={
          repository === undefined || baseBranch === null
            ? undefined
            : { place: where.place, repository, baseBranch }
        }
        pickers={props.setup.pickers}
      >
        {starting === null && (
          <div className="flex min-w-0 flex-wrap items-center gap-1 [view-transition-name:new-thread-options] [&>button]:min-w-0">
            {props.mode}
            {props.setup.chips}
          </div>
        )}
      </MessageBox>
      {starting === null && <div className="flex-1" />}
    </ThreadFrame>
  )
}
