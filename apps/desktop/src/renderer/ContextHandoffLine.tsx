import { useAtomValue } from "@effect/atom-react"
import { harnessDefinitions, localPlace, type RanOn, type Turn } from "@glass/contracts"
import { Option } from "effect"
import { AsyncResult } from "effect/reactivity"
import { ArrowRight, ArrowRightLeft } from "lucide-react"
import { use } from "react"
import { AgentHarnessIcon } from "./AgentHarnessIcon"
import { TranscriptThread } from "./artifactView"
import { findModel } from "./ModelPicker"
import { agentModelsAtom, placeKey } from "./threadsArea"

export interface ContextHandoff {
  readonly from: RanOn
  readonly to: RanOn
}

export const contextHandoffs = (turns: ReadonlyArray<Turn>): ReadonlyMap<string, ContextHandoff> =>
  new Map(
    turns.flatMap(({ id, ranOn: to }, index) => {
      const from = turns[index - 1]?.ranOn

      return from !== undefined && to !== undefined && from.harness !== to.harness
        ? [[id, { from, to }] as const]
        : []
    }),
  )

function RanOnName({ ranOn: { harness, model } }: { ranOn: RanOn }) {
  const place = use(TranscriptThread)?.place ?? localPlace
  const models = AsyncResult.value(useAtomValue(agentModelsAtom(harness, placeKey(place))))
  const harnessName = harnessDefinitions[harness].name

  const name =
    model === null
      ? harnessName
      : (Option.getOrUndefined(Option.map(models, (listed) => findModel(listed, model)))?.name ??
        model)

  return (
    <span className="flex min-w-0 items-center gap-1 text-foreground">
      <AgentHarnessIcon harness={harness} />
      {name !== harnessName && <span className="sr-only">{harnessName}</span>}
      <span className="truncate">{name}</span>
    </span>
  )
}

export function ContextHandoffLine({ from, to }: ContextHandoff) {
  return (
    <div
      role="note"
      aria-label="Context handoff"
      className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground"
    >
      <ArrowRightLeft aria-hidden className="size-3.5 shrink-0" />
      <span className="shrink-0">Context handoff</span>
      <RanOnName ranOn={from} />
      <ArrowRight aria-label="to" className="size-3 shrink-0" />
      <RanOnName ranOn={to} />
    </div>
  )
}
