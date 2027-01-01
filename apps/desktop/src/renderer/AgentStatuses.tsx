import type { BackgroundTask } from "@glass/contracts"
import { cn } from "cn"
import { DateTime } from "effect"
import { Activity, CircleDashed, Square, Terminal } from "lucide-react"
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { TraceCollapsible, TraceIcon } from "@/components/ui/trace"
import { backgroundCounts, backgroundKindText } from "./BackgroundWorkEnded"
import { Elapsed } from "./Elapsed"
import { shortLine } from "./firstLine"
import { SubagentIcon, TaskName } from "./SubagentRow"
import { useStopBackgroundTask } from "./useStopBackgroundTask"

function BackgroundTaskRow(props: {
  threadId: string
  task: BackgroundTask
  shown: boolean
  onStop: () => void
}) {
  const { task } = props
  const { stop, stopping, label, problem } = useStopBackgroundTask(props.threadId, task)

  return (
    <li className="flex flex-col">
      <span className="flex min-w-0 items-center gap-2 text-muted-foreground">
        {task.kind === "subagent" ? (
          <SubagentIcon standing="running" />
        ) : (
          <TraceIcon>
            <Terminal />
          </TraceIcon>
        )}
        <span className="sr-only">{backgroundKindText[task.kind]}</span>
        <TaskName name={task.description} type={task.agentType} />
        <span className="ml-auto flex shrink-0 items-center gap-1">
          {props.shown && <Elapsed startedAt={DateTime.toEpochMillis(task.startedAt)} />}
          <Button
            type="button"
            size="xs"
            variant="ghost"
            className="-mr-2"
            disabled={stopping}
            aria-label={label}
            onClick={() => {
              props.onStop()
              stop()
            }}
          >
            <Square className="fill-current" />
            {stopping ? "Stopping…" : "Stop"}
          </Button>
        </span>
      </span>
      {problem !== null && (
        <span role="alert" className="pl-6 text-destructive">
          {problem}
        </span>
      )}
    </li>
  )
}

function BackgroundTasks(props: { threadId: string; tasks: ReadonlyArray<BackgroundTask> }) {
  const { tasks } = props
  const [expanded, setExpanded] = useState(false)
  const folds = tasks.length > 1
  const open = expanded || !folds

  return (
    <TraceCollapsible open={open} onOpenChange={setExpanded} className="text-sm">
      {folds && (
        <CollapsibleTrigger className="group flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-md text-left text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
          <TraceIcon>
            {tasks.some(({ kind }) => kind === "subagent") ? <CircleDashed /> : <Terminal />}
          </TraceIcon>
          <span className="truncate">
            <span className="text-foreground">{backgroundCounts(tasks)} running</span>
            {` · ${tasks.map(({ description }) => shortLine(description)).join(", ")}`}
          </span>
          <span className="ml-auto flex shrink-0 items-center gap-3">
            <Elapsed
              startedAt={Math.min(...tasks.map((task) => DateTime.toEpochMillis(task.startedAt)))}
            />
            <span aria-hidden className="text-xs group-hover:text-foreground">
              {open ? "Hide" : "Details"}
            </span>
          </span>
        </CollapsibleTrigger>
      )}
      <CollapsibleContent keepMounted>
        <ul
          aria-label="Background tasks"
          className={cn(
            "flex flex-col gap-1",
            folds && "mt-2 ml-[calc(--spacing(2)-1px)] border-l pl-4",
          )}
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
    </TraceCollapsible>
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
          className="flex w-full flex-col gap-2 text-sm text-muted-foreground"
        >
          {props.statuses.map((status) => (
            <span key={status} className="flex items-center gap-2">
              <TraceIcon>
                <Activity />
              </TraceIcon>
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
