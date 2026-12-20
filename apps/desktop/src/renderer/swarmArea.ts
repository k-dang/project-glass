import {
  type AddSwarmMember,
  type NewSwarm,
  type PlanEdit,
  type Swarm,
  type SwarmMember,
  type SendSwarmMessage,
} from "@glass/contracts"
import { Effect, Stream } from "effect"
import { Atom, AtomRegistry } from "effect/reactivity"
import { useAtom } from "@effect/atom-react"
import { Backend, backendRuntime, watchBackend } from "./backend"
import { firstLine } from "./firstLine"

export const swarmsAtom = watchBackend((backend) => backend.WatchSwarms()).pipe(Atom.keepAlive)

export const swarmMessagesAtom = Atom.family((id: string) =>
  watchBackend((backend) => backend.WatchSwarmMessages({ id })),
)

export const startSwarmAtom = backendRuntime.fn((input: NewSwarm, get) =>
  Backend.use((backend) => backend.StartSwarm(input)).pipe(
    Effect.tap(({ id }) =>
      AtomRegistry.toStreamResult(get.registry, swarmsAtom).pipe(
        Stream.filter((all) => all.some((swarm) => swarm.id === id)),
        Stream.runHead,
        Effect.ignore,
      ),
    ),
  ),
)

export const revisePlanAtom = Atom.family((id: string) =>
  backendRuntime.fn((edit: PlanEdit) =>
    Backend.use((backend) => backend.ReviseSwarmPlan({ id, ...edit })),
  ),
)

export const retrySwarmAtom = Atom.family((id: string) =>
  backendRuntime.fn(() => Backend.use((backend) => backend.RetrySwarm({ id }))),
)

export const swarmPowerAtom = Atom.family((id: string) =>
  backendRuntime.fn((on: boolean) => Backend.use((backend) => backend.SetSwarmOn({ id, on }))),
)

export const removeSwarmAtom = Atom.family((id: string) =>
  backendRuntime.fn((discardUncommitted: boolean) =>
    Backend.use((backend) => backend.RemoveSwarm({ id, discardUncommitted })),
  ),
)

export const addMemberAtom = Atom.family((id: string) =>
  backendRuntime.fn((input: Omit<AddSwarmMember, "id">) =>
    Backend.use((backend) => backend.AddSwarmMember({ id, ...input })),
  ),
)

export const dismissMemberAtom = Atom.family((id: string) =>
  backendRuntime.fn((threadId: string) =>
    Backend.use((backend) => backend.RemoveSwarmMember({ id, threadId })),
  ),
)

export const reviewRecruitAtom = Atom.family((id: string) =>
  backendRuntime.fn(({ threadId, approve }: { threadId: string; approve: boolean }) =>
    Backend.use((backend) => backend.ReviewSwarmRecruit({ id, threadId, approve })),
  ),
)

export const sendSwarmAtom = Atom.family((_scope: string) =>
  backendRuntime.fn((post: SendSwarmMessage) =>
    Backend.use((backend) => backend.SendSwarmMessage(post)),
  ),
)

export const swarmTitle = (swarm: Swarm) => firstLine(swarm.objective)

export const peerName = (swarm: Swarm, id: string | null) =>
  id === null ? "You" : (swarm.members.find((m) => m.threadId === id)?.name ?? "Former peer")

export const joined = (member: SwarmMember) => member.state === "joined"

type PendingInput =
  | Omit<AddSwarmMember, "id" | "requestId">
  | Omit<NewSwarm, "id">
  | Omit<SendSwarmMessage, "id" | "messageId">

const pendingRequest = Atom.family((_scope: string) =>
  Atom.make<{ input: PendingInput; id: string } | null>(null).pipe(Atom.keepAlive),
)

export const pendingLaunchAtom = Atom.make((get) => {
  const input = get(pendingRequest("launch"))?.input

  return input && "baseBranch" in input ? input : null
})

export function useRetryKey(scope: string) {
  const [last, setLast] = useAtom(pendingRequest(scope))

  return {
    forInput: (input: PendingInput) => {
      if (last && JSON.stringify(last.input) === JSON.stringify(input)) return last.id

      const id = crypto.randomUUID()
      setLast({ input, id })

      return id
    },
    accepted: () => {
      setLast(null)
    },
  }
}
