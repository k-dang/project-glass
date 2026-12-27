import { useAtomSet, useAtomValue } from "@effect/atom-react"
import type { BackgroundTask } from "@glass/contracts"
import { cn } from "cn"
import { DateTime, Predicate } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Activity, Bot, ChevronDown, Square, Terminal } from "lucide-react"
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { backgroundKindText } from "./BackgroundWorkEnded"
import { Elapsed } from "./Elapsed"
import { shortLine } from "./firstLine"
import { counted } from "./plural"
import { problemText, settledProblem } from "./problems"
import { threadColumn } from "./threadColumn"
import { stopBackgroundTaskAtom, ThreadBackgroundTask } from "./threadsArea"

function KindIcon(props: { kind: BackgroundTask["kind"] }) {
  const Icon = props.kind === "command" ? Terminal : Bot

  return <Icon aria-hidden className="size-3 shrink-0" />
}

function BackgroundTaskRow(props: {
  threadId: string
  task: BackgroundTask
  shown: boolean
  onStop: () => void
}) {
  const { task } = props

  const atom = stopBackgroundTaskAtom(
    new ThreadBackgroundTask({ threadId: props.threadId, taskId: task.taskId }),
  )

  const stopped = useAtomValue(atom)
  const stop = useAtomSet(atom)
  const stopping = stopped.waiting || AsyncResult.isSuccess(stopped)
  const problem = settledProblem(stopped)

  return (
    <li className="flex flex-col">
      <span className="flex items-center gap-2 rounded-md py-0.5 pr-1 pl-2 text-muted-foreground hover:bg-muted/50">
        <KindIcon kind={task.kind} />
        <span className="sr-only">{backgroundKindText[task.kind]}</span>
        <span className="truncate">
          <span className="text-foreground">{task.description}</span>
          {task.agentType !== undefined && ` ${task.agentType}`}
        </span>
        {props.shown && <Elapsed startedAt={DateTime.toEpochMillis(task.startedAt)} />}
        <Button
          type="button"
          size="xs"
          variant="ghost"
          className="ml-auto"
          disabled={stopping}
          aria-label={`${stopping ? "Stopping" : "Stop"} ${task.description}`}
          onClick={() => {
            props.onStop()
            stop()
          }}
        >
          <Square className="fill-current" />
          {stopping ? "Stopping…" : "Stop"}
        </Button>
      </span>
      {problem !== null && (
        <span role="alert" className="py-0.5 pl-7 text-destructive">
          {problemText(problem)}
        </span>
      )}
    </li>
  )
}

const runningText = (tasks: ReadonlyArray<BackgroundTask>) => {
  const subagents = tasks.filter(({ kind }) => kind === "subagent").length
  const counts = [counted(subagents, "subagent"), counted(tasks.length - subagents, "command")]

  return `${counts.filter(Predicate.isString).join(", ")} running`
}

function BackgroundTasks(props: { threadId: string; tasks: ReadonlyArray<BackgroundTask> }) {
  const { tasks } = props
  const [expanded, setExpanded] = useState(false)
  const folds = tasks.length > 1
  const open = expanded || !folds

  return (
    <Collapsible
      open={open}
      onOpenChange={setExpanded}
      className={cn(threadColumn, "w-full px-6 pt-2 text-xs")}
    >
      {folds && (
        <CollapsibleTrigger className="group flex w-full items-center gap-2 rounded-md py-1 pr-2 pl-2 text-left text-muted-foreground outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
          <KindIcon kind={tasks.some(({ kind }) => kind === "subagent") ? "subagent" : "command"} />
          <span className="truncate">
            <span className="text-foreground">{runningText(tasks)}</span>
            {` · ${tasks.map(({ description }) => shortLine(description)).join(", ")}`}
          </span>
          <Elapsed
            startedAt={Math.min(...tasks.map((task) => DateTime.toEpochMillis(task.startedAt)))}
          />
          <ChevronDown
            aria-hidden
            className="ml-auto size-3.5 shrink-0 group-data-open:rotate-180"
          />
        </CollapsibleTrigger>
      )}
      <CollapsibleContent keepMounted>
        <ul
          aria-label="Background tasks"
          className={cn("flex flex-col gap-0.5", folds && "max-h-40 overflow-y-auto pl-3")}
        >
          {tasks.map((task) => (
            <BackgroundTaskRow
              key={task.taskId}
              threadId={props.threadId}
              task={task}
              shown={open}
              onStop={() => setExpanded(true)}
            />
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  )
}

export function AgentStatuses(props: {
  threadId: string
  statuses: ReadonlyArray<string>
  tasks: ReadonlyArray<BackgroundTask>
}) {
  return (
    <>
      {props.statuses.length > 0 && (
        <output
          aria-label="Agent statuses"
          className={cn(threadColumn, "flex w-full flex-col gap-0.5 px-6 pt-2 text-xs")}
        >
          {props.statuses.map((status) => (
            <span
              key={status}
              className="flex items-center gap-2 py-0.5 pl-2 text-muted-foreground"
            >
              <Activity aria-hidden className="size-3 shrink-0" />
              {status}
            </span>
          ))}
        </output>
      )}
      {props.tasks.length > 0 && (
        <BackgroundTasks key={props.threadId} threadId={props.threadId} tasks={props.tasks} />
      )}
    </>
  )
}
