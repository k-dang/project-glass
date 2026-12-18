import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import type { Swarm } from "@glass/contracts"
import { Link } from "@tanstack/react-router"
import { Option } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Network } from "lucide-react"
import { useId } from "react"
import { ProblemAlert } from "./ProblemAlert"
import { streamProblem } from "./problems"
import { isBusy, isWaitingOnYou, standingsAtom } from "./standing"
import { joined, swarmsAtom, swarmTitle } from "./swarmArea"
import { GroupHeading, threadLink } from "./ThreadNavGroup"

export function SwarmRows() {
  const groups = useAtomValue(swarmsAtom)
  const retrySwarms = useAtomRefresh(swarmsAtom)
  const swarms = Option.getOrElse(AsyncResult.value(groups), () => [])

  return (
    <>
      {AsyncResult.isFailure(groups) && (
        <ProblemAlert
          problem={streamProblem(groups.cause)}
          action={{ label: "Retry", run: retrySwarms }}
        />
      )}
      {swarms.length > 0 && (
        <section aria-label="Swarms" className="flex flex-col gap-1">
          <GroupHeading name="Swarms" />
          <ul className="flex flex-col gap-0.5">
            {swarms.map((swarm) => (
              <SwarmRow key={swarm.id} swarm={swarm} />
            ))}
          </ul>
        </section>
      )}
    </>
  )
}

function SwarmRow({ swarm }: { swarm: Swarm }) {
  const description = useId()
  const members = swarm.members

  const waiting = useAtomValue(standingsAtom, (standing) =>
    members.some(
      (m) => (swarm.on && m.state === "proposed") || isWaitingOnYou(standing(m.threadId)),
    ),
  )

  const failed = members.some((m) => m.state === "failed")

  const working = useAtomValue(
    standingsAtom,
    (standing) => members.filter((m) => isBusy(standing(m.threadId))).length,
  )

  const title = swarmTitle(swarm)

  return (
    <li data-shift-key={swarm.id} className="group/row">
      <Link
        className={threadLink}
        to="/threads/swarm/$swarmId"
        params={{ swarmId: swarm.id }}
        aria-label={title}
        aria-describedby={description}
      >
        <span className="flex items-center gap-2 text-sm font-semibold">
          <Network aria-hidden className="size-4 shrink-0" />
          <span className="truncate">{title}</span>
        </span>
        <span
          id={description}
          className="flex items-center gap-1 pl-6 text-xs text-muted-foreground"
        >
          {swarm.on ? `${members.filter(joined).length} joined` : "Off"}
          {working > 0 && <span className="text-info">· {working} working</span>}
          {waiting && <span className="truncate text-modified">· Waiting on you</span>}
          {failed && <span className="truncate text-destructive">· Failed to join</span>}
        </span>
      </Link>
    </li>
  )
}
