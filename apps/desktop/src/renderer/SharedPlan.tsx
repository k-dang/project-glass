import { useAtom } from "@effect/atom-react"
import type { Assignment, PlanEdit, Swarm, SwarmMember } from "@glass/contracts"
import { Equal, Exit, Record } from "effect"
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { ChipSelect } from "./chips"
import { ProblemAlert } from "./ProblemAlert"
import { settledProblem } from "./problems"
import { joined, revisePlanAtom } from "./swarmArea"
import { ThreadMarkdown } from "./TurnParts"

const progressLabels = {
  planned: "Planned",
  "in progress": "In progress",
  blocked: "Blocked",
  done: "Done",
}

function PlanEditor({
  swarm,
  member,
  close,
}: {
  swarm: Swarm
  member?: SwarmMember
  close: () => void
}) {
  const [result, revise] = useAtom(revisePlanAtom(swarm.id), { mode: "promiseExit" })
  const [planVersion, setVersion] = useState(swarm.planVersion)
  const [owner, setOwner] = useState(member?.threadId ?? "")
  const current = member && swarm.plan.assignments[member.threadId]
  const [original] = useState(current)
  const sourceChanged = original !== undefined && !Equal.equals(original, current)
  const [text, setText] = useState(member ? (original?.work ?? "") : swarm.plan.summary)
  const [progress, setProgress] = useState<Assignment["progress"]>(original?.progress ?? "planned")
  const [blocker, setBlocker] = useState(original?.blocker ?? "")

  const available = swarm.members.filter(
    (m) => joined(m) && (m.threadId === member?.threadId || !swarm.plan.assignments[m.threadId]),
  )

  const changed = planVersion !== swarm.planVersion
  const problem = settledProblem(result, "Couldn't update the plan")

  const save = async (edit: PlanEdit) => {
    if (Exit.isSuccess(await revise(edit))) close()
  }

  const submit = () => {
    if (!member) return save({ planVersion, summary: text })

    const assignment = {
      work: text.trim(),
      progress,
      blocker: progress === "blocked" ? blocker.trim() : null,
    }

    const target = { threadId: owner, assignment }

    return save({
      planVersion,
      changes:
        !original || owner === member.threadId
          ? [target]
          : [{ threadId: member.threadId, assignment: null }, target],
    })
  }

  return (
    <fieldset disabled={result.waiting} className="grid min-w-0 gap-2 py-2">
      <Textarea
        aria-label={member ? "Assignment" : "Plan summary"}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      {member && (
        <>
          <div className="flex flex-wrap gap-2">
            <ChipSelect
              label="Owner"
              value={owner}
              items={available.map((m) => ({ value: m.threadId, label: m.name }))}
              onValueChange={setOwner}
              placeholder="Choose owner"
            />
            <ChipSelect<Assignment["progress"]>
              label="Progress"
              value={progress}
              items={Record.keys(progressLabels).map((value) => ({
                value,
                label: progressLabels[value],
              }))}
              onValueChange={setProgress}
            />
          </div>
          {progress === "blocked" && (
            <Textarea
              aria-label="Blocker"
              placeholder="What's blocking this work?"
              value={blocker}
              onChange={(e) => setBlocker(e.target.value)}
            />
          )}
        </>
      )}
      {sourceChanged ? (
        <div role="alert" className="text-xs text-modified">
          This assignment changed. Copy any edits you want to keep, then cancel and reopen it.
        </div>
      ) : changed ? (
        <div role="alert" className="text-xs text-modified">
          The plan changed. Compare your draft with the latest version above.
          <Button size="sm" variant="outline" onClick={() => setVersion(swarm.planVersion)}>
            Keep draft for version {swarm.planVersion}
          </Button>
        </div>
      ) : (
        problem && <ProblemAlert problem={problem} />
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          disabled={
            changed ||
            sourceChanged ||
            (!!member &&
              (!text.trim() ||
                !available.some((m) => m.threadId === owner) ||
                (progress === "blocked" && !blocker.trim())))
          }
          onClick={() => void submit()}
        >
          Save
        </Button>
        <Button size="sm" variant="outline" onClick={close}>
          Cancel
        </Button>
        {member && original && (
          <Button
            size="sm"
            variant="ghost"
            disabled={changed || sourceChanged}
            onClick={() =>
              void save({ planVersion, changes: [{ threadId: member.threadId, assignment: null }] })
            }
          >
            Clear assignment
          </Button>
        )}
      </div>
    </fieldset>
  )
}

export function SharedPlan({ swarm }: { swarm: Swarm }) {
  const [editing, setEditing] = useState<string | null>(null)
  const close = () => setEditing(null)
  const { summary, assignments } = swarm.plan

  return (
    <>
      {summary && <ThreadMarkdown text={summary} />}
      {editing === "summary" ? (
        <PlanEditor swarm={swarm} close={close} />
      ) : (
        <Button
          size="sm"
          variant="ghost"
          disabled={!!editing}
          onClick={() => setEditing("summary")}
        >
          Edit summary
        </Button>
      )}
      <ul aria-label="Assignments" className="mt-2 divide-y border-t">
        {swarm.members.map((member) => {
          const { threadId, name } = member
          const task = assignments[threadId]

          if (!joined(member) && !task && editing !== threadId) return null

          return (
            <li key={threadId} className="py-2">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-medium">
                  {name}
                  {member.state === "left" && " · Left"}
                </span>
                {task && (
                  <span className={task.blocker ? "text-modified" : "text-muted-foreground"}>
                    {progressLabels[task.progress]}
                    {member.state === "left" && task.progress !== "done" && " · Needs reassignment"}
                  </span>
                )}
                {editing !== threadId && (
                  <Button
                    className="ml-auto"
                    size="sm"
                    variant="ghost"
                    aria-label={"Edit assignment for " + name}
                    disabled={!!editing}
                    onClick={() => setEditing(threadId)}
                  >
                    {task ? "Edit" : "Assign"}
                  </Button>
                )}
              </div>
              {task && <p className="whitespace-pre-wrap">{task.work}</p>}
              {task?.blocker && (
                <p className="text-xs whitespace-pre-wrap text-modified">{task.blocker}</p>
              )}
              {editing === threadId && <PlanEditor swarm={swarm} member={member} close={close} />}
            </li>
          )
        })}
      </ul>
    </>
  )
}
