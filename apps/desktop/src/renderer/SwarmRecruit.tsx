import { useAtom, useAtomValue } from "@effect/atom-react"
import { localPlace, type SwarmMember } from "@glass/contracts"
import { useNavigate } from "@tanstack/react-router"
import { Exit } from "effect"
import { toast } from "@/components/ui/toast"
import { selectedModel } from "./ModelPicker"
import { problemOf } from "./problems"
import { AsyncResult } from "effect/reactivity"
import { Button } from "@/components/ui/button"
import { reviewRecruitAtom } from "./swarmArea"
import { agentModelsAtom, placeKey } from "./threadsArea"

export function PeerModel({ member }: { member: SwarmMember }) {
  const result = useAtomValue(agentModelsAtom(member.harness, placeKey(localPlace)))
  const models = AsyncResult.isSuccess(result) ? result.value : undefined

  const choice = models && selectedModel(models, member.model)

  return (
    <span
      title={member.model ?? "Harness default"}
      className="truncate text-xs text-muted-foreground"
    >
      {choice?.name ?? member.model ?? "Default model"}
      {member.effort && ` · ${member.effort}`}
    </span>
  )
}

export function RecruitActions({
  swarmId,
  member,
  enabled,
}: {
  swarmId: string
  member: SwarmMember
  enabled: boolean
}) {
  const navigate = useNavigate()
  const [decision, review] = useAtom(reviewRecruitAtom(swarmId), { mode: "promiseExit" })

  const decide = async (approve: boolean) => {
    const exit = await review({ threadId: member.threadId, approve })

    const problem = Exit.isFailure(exit)
      ? problemOf(exit.cause).detail
      : exit.value.members.find((m) => m.threadId === member.threadId)?.problem

    if (problem)
      toast({
        type: "error",
        title: `Couldn’t ${approve ? "start" : "decline"} ${member.name}`,
        description: problem,
        action: {
          label: "Open swarm",
          onAction: () => void navigate({ to: "/threads/swarm/$swarmId", params: { swarmId } }),
        },
      })
  }

  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        disabled={decision.waiting}
        onClick={() => void decide(false)}
      >
        Decline
      </Button>
      <Button size="sm" disabled={decision.waiting || !enabled} onClick={() => void decide(true)}>
        Approve & start
      </Button>
    </>
  )
}
