import { RegistryContext, useAtomValue } from "@effect/atom-react"
import type { ListedSchedule } from "@glass/contracts"
import { AsyncResult } from "effect/reactivity"
import { useContext } from "react"
import { Button } from "@/components/ui/button"
import { watchBackend } from "./backend"
import { streamProblem } from "./problems"
import { scheduleText } from "./scheduleText"
import {
  SettingAlert,
  SettingEmpty,
  SettingLoading,
  SettingRow,
  SettingsGroup,
  SettingsPage,
} from "./SettingsPage"
import { endSubscription } from "./threadsArea"

const schedulesAtom = watchBackend((backend) => backend.WatchSchedules())

function ScheduleRow({ schedule }: { schedule: ListedSchedule }) {
  const registry = useContext(RegistryContext)

  const { label, fullName, details } = scheduleText(
    schedule.schedule,
    schedule.note,
    schedule.nextDue,
  )

  return (
    <li>
      <SettingRow label={label} description={[schedule.thread.name, ...details].join(" · ")}>
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={`End ${fullName}`}
          onClick={() =>
            void endSubscription(
              registry,
              { subscriber: schedule.thread.id, subscriptionId: schedule.id },
              fullName,
            )
          }
        >
          End
        </Button>
      </SettingRow>
    </li>
  )
}

export function SchedulesSettings() {
  const schedules = useAtomValue(schedulesAtom)

  return (
    <SettingsPage section="schedules">
      <SettingsGroup>
        {AsyncResult.builder(schedules)
          .onInitial(() => <SettingLoading>Loading Schedules…</SettingLoading>)
          .onFailure((cause) => <SettingAlert problem={streamProblem(cause)} />)
          .onSuccess((listed) =>
            listed.length === 0 ? (
              <SettingEmpty>No Schedules.</SettingEmpty>
            ) : (
              <ul aria-label="Schedules" className="divide-y">
                {listed.map((schedule) => (
                  <ScheduleRow key={schedule.id} schedule={schedule} />
                ))}
              </ul>
            ),
          )
          .render()}
      </SettingsGroup>
    </SettingsPage>
  )
}
