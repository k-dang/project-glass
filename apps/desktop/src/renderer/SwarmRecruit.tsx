import { useAtom, useAtomValue } from "@effect/atom-react"
import { useState } from "react"
import { Input } from "@/components/ui/input"
import {
  AgentHarness,
  harnessDefinitions,
  type Swarm,
  type SwarmPeer,
  localPlace,
  type SwarmMember,
} from "@glass/contracts"
import { useNavigate } from "@tanstack/react-router"
import { Exit } from "effect"
import { toast } from "@/components/ui/toast"
import { ModelPicker, selectedModel } from "./ModelPicker"
import { problemOf } from "./problems"
import { AsyncResult } from "effect/reactivity"
import { Button } from "@/components/ui/button"
import { addMemberAtom, useRetryKey, reviewRecruitAtom } from "./swarmArea"
import { harnessStatusesAtom, agentModelsAtom, placeKey } from "./threadsArea"

export function PeerModel({ member }: { member: SwarmMember }) {
  const result = useAtomValue(agentModelsAtom(member.harness, placeKey(localPlace)))
  const models = AsyncResult.isSuccess(result) ? result.value : undefined

  const model = member.resolvedModel ?? member.model
  const choice = models && selectedModel(models, model)

  return (
    <span title={model ?? "Harness default"} className="truncate text-xs text-muted-foreground">
      {choice?.name ?? model ?? "Default model"} · {member.effort ?? "Default effort"}
    </span>
  )
}

export function AddAgent({ swarm }: { swarm: Swarm }) {
  const [peer, setPeer] = useState<SwarmPeer | null>(null)
  const [purpose, setPurpose] = useState("")
  const key = useRetryKey("add:" + swarm.id)
  const [result, add] = useAtom(addMemberAtom(swarm.id), { mode: "promiseExit" })
  const status = useAtomValue(harnessStatusesAtom(placeKey(localPlace)))

  const options = AgentHarness.literals.filter(
    (h) =>
      harnessDefinitions[h].permissionModes.includes(swarm.permissionMode) &&
      AsyncResult.isSuccess(status) &&
      status.value[h]?._tag === "Usable",
  )

  const choose = (harness: AgentHarness) => setPeer({ harness, model: null, effort: null })

  const submit = async () => {
    if (!peer || !purpose.trim()) return
    const input = { ...peer, purpose: purpose.trim() }
    const exit = await add({ ...input, requestId: key.forInput(input) })

    if (Exit.isFailure(exit)) {
      toast({
        type: "error",
        title: "Couldn’t add agent",
        description: problemOf(exit.cause).detail,
      })

      return
    }

    key.accepted()
    setPeer(null)
    setPurpose("")
  }

  if (!peer)
    return (
      <Button
        size="sm"
        variant="outline"
        disabled={!options.length}
        onClick={() =>
          choose(
            options.includes(swarm.members[0].harness)
              ? swarm.members[0].harness
              : (options[0] ?? swarm.members[0].harness),
          )
        }
      >
        Add agent
      </Button>
    )

  return (
    <div className="flex flex-wrap items-center gap-2 p-2" inert={result.waiting}>
      <ModelPicker
        {...peer}
        placeKey={placeKey(localPlace)}
        harnessChoice={{ options, onChange: choose }}
        onChange={(choice) => setPeer({ ...peer, ...choice })}
      />
      <Input
        className="min-w-40 flex-1"
        aria-label="Agent purpose"
        placeholder="What should this agent do?"
        value={purpose}
        onChange={(event) => setPurpose(event.currentTarget.value)}
      />
      <Button size="sm" variant="ghost" onClick={() => setPeer(null)}>
        Cancel
      </Button>
      <Button
        size="sm"
        disabled={!purpose.trim() || !options.includes(peer.harness)}
        onClick={() => void submit()}
      >
        Start agent
      </Button>
      <p className="w-full text-xs text-muted-foreground">
        Starts one fresh agent on this worktree and can incur charges.
      </p>
    </div>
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
