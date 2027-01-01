import { useAtomValue } from "@effect/atom-react"
import type { BackgroundTask } from "@glass/contracts"
import { DateTime } from "effect"
import { Bot, Square } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Elapsed } from "./Elapsed"
import { Problem } from "./Problem"
import { agentStatusesStateAtom, useActiveTranscriptAtom, useThreadAtoms } from "./thread"
import { useStopBackgroundTask } from "./useStopBackgroundTask"

function RunningSubagent(props: { threadId: string; task: BackgroundTask }) {
  const { task } = props
  const { stop, stopping, label, problem } = useStopBackgroundTask(props.threadId, task)

  return (
    <li className="px-2 text-xs">
      <div className="flex h-8 items-center gap-2.5">
        <Bot aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate">{task.description}</span>
        <Elapsed startedAt={DateTime.toEpochMillis(task.startedAt)} />
        <Button
          variant="ghost"
          size="icon-xs"
          disabled={stopping}
          aria-label={label}
          onClick={stop}
        >
          <Square aria-hidden className="fill-current" />
        </Button>
      </div>
      <Problem problem={problem} />
    </li>
  )
}

export function ThreadSubagents(props: { threadId: string }) {
  const transcript = useActiveTranscriptAtom(useThreadAtoms())
  const { backgroundTasks } = useAtomValue(agentStatusesStateAtom(transcript))
  const running = backgroundTasks.filter(({ kind }) => kind === "subagent")

  if (running.length === 0) return null

  return (
    <>
      <div className="px-2 py-1 text-xs text-muted-foreground">
        Subagents · {running.length} running
      </div>
      <ul aria-label="Subagents">
        {running.map((task) => (
          <RunningSubagent key={task.taskId} threadId={props.threadId} task={task} />
        ))}
      </ul>
    </>
  )
}
