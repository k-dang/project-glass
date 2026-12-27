import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk"
import { AgentStatusesChanged, type BackgroundTask, type BackgroundWork } from "@glass/contracts"
import type { DateTime } from "effect"

interface UnendedTask {
  readonly task: BackgroundTask
  readonly startedBySubagent: boolean
}

export interface BackgroundTasks {
  readonly unendedById: ReadonlyMap<string, UnendedTask>
  readonly runningIds: ReadonlyArray<string>
  readonly awaitingTurn: { readonly sentToModel: boolean } | null
}

export const noBackgroundTasks: BackgroundTasks = {
  unendedById: new Map(),
  runningIds: [],
  awaitingTurn: null,
}

const kinds = new Map<string, BackgroundWork["kind"]>([
  ["local_agent", "subagent"],
  ["local_bash", "command"],
])

interface TaskFrame {
  readonly task_id: string
  readonly task_type?: string | undefined
  readonly subagent_type?: string | undefined
  readonly description: string
  readonly ambient?: boolean | undefined
  readonly parent_task_id?: string | undefined
}

const taskOf = (
  frame: TaskFrame,
  known: UnendedTask | undefined,
  toolUseId: string | undefined,
  now: DateTime.Utc,
): UnendedTask | null => {
  const kind = kinds.get(frame.task_type ?? "")

  if (kind === undefined || frame.ambient === true) return null

  return {
    task: {
      taskId: frame.task_id,
      kind,
      ...(frame.subagent_type !== undefined && { agentType: frame.subagent_type }),
      description: frame.description,
      toolCallId: toolUseId ?? known?.task.toolCallId ?? null,
      startedAt: known?.task.startedAt ?? now,
    },
    startedBySubagent: frame.parent_task_id !== undefined,
  }
}

const endedDescription = ({ kind, agentType, description }: BackgroundTask) =>
  kind === "subagent" ? `${agentType ?? "subagent"}: ${description}` : description

interface Ended {
  readonly work: BackgroundWork
  readonly toolCallId: string | null
  readonly wakesMainAgent: boolean
}

interface Tracked {
  readonly tasks: BackgroundTasks
  readonly ended: Ended | null
}

const unchanged = (tasks: BackgroundTasks): Tracked => ({ tasks, ended: null })

export const trackBackgroundTasks = (
  tasks: BackgroundTasks,
  message: SDKMessage,
  now: DateTime.Utc,
): Tracked => {
  if (message.type === "result")
    return unchanged(
      tasks.awaitingTurn?.sentToModel === true ? { ...tasks, awaitingTurn: null } : tasks,
    )

  if (message.type !== "system") return unchanged(tasks)

  switch (message.subtype) {
    case "task_started": {
      const known = tasks.unendedById.get(message.task_id)
      const task = taskOf(message, known, message.tool_use_id, now)

      if (task === null) return unchanged(tasks)

      return {
        tasks: { ...tasks, unendedById: new Map(tasks.unendedById).set(message.task_id, task) },
        ended: null,
      }
    }

    case "background_tasks_changed": {
      const unendedById = new Map(tasks.unendedById)
      const runningIds: Array<string> = []

      for (const frame of message.tasks) {
        const task = taskOf(frame, tasks.unendedById.get(frame.task_id), undefined, now)

        if (task === null) continue

        unendedById.set(frame.task_id, task)
        runningIds.push(frame.task_id)
      }

      return { tasks: { ...tasks, unendedById, runningIds }, ended: null }
    }

    case "task_notification": {
      const unended = tasks.unendedById.get(message.task_id)

      if (unended === undefined) return unchanged(tasks)

      const { task, startedBySubagent } = unended

      const unendedById = new Map(tasks.unendedById)
      unendedById.delete(message.task_id)

      const toldToAgent = task.kind === "subagent" || message.status !== "stopped"
      const startsTurn = tasks.runningIds.includes(message.task_id) && toldToAgent

      return {
        tasks: {
          unendedById,
          runningIds: tasks.runningIds.filter((id) => id !== message.task_id),
          awaitingTurn: startsTurn ? { sentToModel: false } : tasks.awaitingTurn,
        },
        ended: {
          work: { kind: task.kind, description: endedDescription(task), outcome: message.status },
          toolCallId: message.tool_use_id ?? task.toolCallId,
          wakesMainAgent: toldToAgent && !startedBySubagent,
        },
      }
    }

    case "status":
      return message.status === "requesting" && tasks.awaitingTurn !== null
        ? unchanged({ ...tasks, awaitingTurn: { sentToModel: true } })
        : unchanged(tasks)

    case "session_state_changed":
      return unchanged(message.state === "idle" ? { ...tasks, awaitingTurn: null } : tasks)

    default:
      return unchanged(tasks)
  }
}

export const backgroundActivity = (tasks: BackgroundTasks) =>
  AgentStatusesChanged.make({
    backgroundTasks: tasks.runningIds.flatMap((id) => tasks.unendedById.get(id)?.task ?? []),
    awaitsTurn: tasks.runningIds.length === 0 && tasks.awaitingTurn !== null,
  })
