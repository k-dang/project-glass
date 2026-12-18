import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import {
  harnessDefinitions,
  type ThreadDestination,
  type SwarmDestination,
  repositoryKey,
} from "@glass/contracts"
import { AsyncResult } from "effect/reactivity"
import { joined, swarmsAtom, swarmTitle } from "./swarmArea"
import { Network, Sparkles } from "lucide-react"
import { threadsAtom, placeNames } from "./threadsArea"
import { ContinueCard, ContinueCardLoading, ContinueInvitation } from "./ContinueCard"
import { ProblemAlert } from "./ProblemAlert"
import { streamProblem } from "./problems"

function ThreadInvitation(props: { title: string }) {
  return (
    <ContinueInvitation
      link={{ to: "/threads/new" }}
      icon={Sparkles}
      title={props.title}
      hint="Start a Thread and Glass will remember your place."
      action="Start a Thread"
    />
  )
}

export function ThreadContinueCard(props: {
  destination: ThreadDestination | SwarmDestination | undefined
}) {
  return props.destination === undefined ? (
    <ThreadInvitation title="No Thread yet" />
  ) : "swarmId" in props.destination ? (
    <LastSwarm id={props.destination.swarmId} />
  ) : (
    <LastThread destination={props.destination} />
  )
}

function LastSwarm({ id }: { id: string }) {
  const result = useAtomValue(swarmsAtom)
  const retry = useAtomRefresh(swarmsAtom)

  return AsyncResult.builder(result)
    .onSuccess((swarms) => {
      const swarm = swarms.find((s) => s.id === id)

      return swarm === undefined ? (
        <ThreadInvitation title="Your last swarm is gone" />
      ) : (
        <ContinueCard
          link={{ to: "/threads/swarm/$swarmId", params: { swarmId: id } }}
          name={swarmTitle(swarm)}
          icon={Network}
          subtitle={`Swarm · ${swarm.on ? `${swarm.members.filter(joined).length} joined` : "Off"} · ${repositoryKey(swarm.repository)}`}
        />
      )
    })
    .onFailure((cause) => (
      <ProblemAlert problem={streamProblem(cause)} action={{ label: "Try again", run: retry }} />
    ))
    .orElse(() => <ContinueCardLoading label="Loading your swarm…" />)
}

function LastThread(props: { destination: ThreadDestination }) {
  const result = useAtomValue(threadsAtom)
  const retry = useAtomRefresh(threadsAtom)

  return AsyncResult.builder(result)
    .onSuccess((threads) => {
      const thread = threads.find(({ id }) => id === props.destination.threadId)

      return thread === undefined ? (
        <ThreadInvitation title="Your last Thread is gone" />
      ) : (
        <ContinueCard
          link={{
            to: "/threads/$threadId",
            params: { threadId: thread.id },
          }}
          name={thread.name}
          icon={Sparkles}
          subtitle={`Threads · ${repositoryKey(thread.repository)} · ${harnessDefinitions[thread.harness].name} · ${placeNames[thread.place._tag]}`}
        />
      )
    })
    .onFailure((cause) => (
      <ProblemAlert problem={streamProblem(cause)} action={{ label: "Try again", run: retry }} />
    ))
    .orElse(() => <ContinueCardLoading label="Loading your Threads…" />)
}
