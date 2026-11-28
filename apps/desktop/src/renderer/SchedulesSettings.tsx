import { useAtomSet, useAtomValue } from "@effect/atom-react"
import type { ListedSchedule, ScheduleWakes } from "@glass/contracts"
import { Match, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Button } from "@/components/ui/button"
import { Backend, backendRuntime } from "./backend"
import { dueText } from "./dueText"
import { firstLine } from "./firstLine"
import { ProblemAlert } from "./ProblemAlert"
import { streamProblem } from "./problems"
import { SettingsSection } from "./SettingsSection"
import { endSubscriptionAtom } from "./threadsArea"

const schedulesAtom = backendRuntime.atom(
  Stream.unwrap(Backend.useSync((backend) => backend.WatchSchedules())),
)

const wakesName = (wakes: ScheduleWakes) =>
  Match.valueTags(wakes, { Thread: ({ name }) => name, GlobalChat: () => "Global chat" })

function ScheduleRow({ schedule: { subscription, wakes, nextDue } }: { schedule: ListedSchedule }) {
  const end = useAtomSet(endSubscriptionAtom(subscription.subscriber))
  const label = firstLine(subscription.note)

  return (
    <li className="flex items-center justify-between gap-6 py-3">
      <span className="min-w-0">
        <span className="block truncate">{label}</span>
        <span className="mt-1 block text-muted-foreground">
          {wakesName(wakes)} · {dueText(nextDue)}
        </span>
      </span>
      <Button
        type="button"
        variant="outline"
        aria-label={`End the Schedule ${label}`}
        onClick={() => end(subscription.id)}
      >
        End
      </Button>
    </li>
  )
}

export function SchedulesSettings() {
  const schedules = useAtomValue(schedulesAtom)

  return (
    <SettingsSection
      title="Schedules"
      description="The set times agents asked Glass to wake a Thread or the Global chat. Ending one cancels it."
    >
      {AsyncResult.builder(schedules)
        .onInitial(() => <p className="text-sm text-muted-foreground">Loading Schedules…</p>)
        .onFailure((cause) => <ProblemAlert problem={streamProblem(cause)} />)
        .onSuccess((listed) =>
          listed.length === 0 ? (
            <p className="text-sm text-muted-foreground">No Schedules.</p>
          ) : (
            <ul aria-label="Schedules" className="divide-y text-sm">
              {listed.map((schedule) => (
                <ScheduleRow key={schedule.subscription.id} schedule={schedule} />
              ))}
            </ul>
          ),
        )
        .render()}
    </SettingsSection>
  )
}
