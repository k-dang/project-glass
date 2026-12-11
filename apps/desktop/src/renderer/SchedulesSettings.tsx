import { useAtomSet, useAtomValue } from "@effect/atom-react"
import type { ListedSchedule, ScheduleSubscriber } from "@glass/contracts"
import { Match, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Button } from "@/components/ui/button"
import { Backend, backendRuntime } from "./backend"
import { ProblemAlert } from "./ProblemAlert"
import { streamProblem } from "./problems"
import { scheduleText } from "./scheduleText"
import { SettingsSection } from "./SettingsSection"
import { endSubscriptionAtom } from "./threadsArea"

const schedulesAtom = backendRuntime.atom(
  Stream.unwrap(Backend.useSync((backend) => backend.WatchSchedules())),
)

const subscriberName = (subscriber: ScheduleSubscriber) =>
  Match.valueTags(subscriber, { Thread: ({ name }) => name, GlobalChat: () => "Global chat" })

function ScheduleRow({ schedule }: { schedule: ListedSchedule }) {
  const end = useAtomSet(endSubscriptionAtom(schedule.subscriber.id))

  const { label, endLabel, details } = scheduleText(
    schedule.schedule,
    schedule.note,
    schedule.nextDue,
  )

  return (
    <li className="flex items-center justify-between gap-6 py-3">
      <span className="min-w-0">
        <span className="block truncate">{label}</span>
        <span className="mt-1 block text-muted-foreground">
          {[subscriberName(schedule.subscriber), ...details].join(" · ")}
        </span>
      </span>
      <Button
        type="button"
        variant="outline"
        aria-label={endLabel}
        onClick={() => end(schedule.id)}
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
      description="The set times a Thread's agent or the Global chat added for itself, each with a note on what to do then. Ending one cancels it."
    >
      {AsyncResult.builder(schedules)
        .onInitial(() => (
          <p aria-busy className="text-sm text-muted-foreground">
            Loading Schedules…
          </p>
        ))
        .onFailure((cause) => <ProblemAlert problem={streamProblem(cause)} />)
        .onSuccess((listed) =>
          listed.length === 0 ? (
            <p className="text-sm text-muted-foreground">No Schedules.</p>
          ) : (
            <ul aria-label="Schedules" className="divide-y text-sm">
              {listed.map((schedule) => (
                <ScheduleRow key={schedule.id} schedule={schedule} />
              ))}
            </ul>
          ),
        )
        .render()}
    </SettingsSection>
  )
}
