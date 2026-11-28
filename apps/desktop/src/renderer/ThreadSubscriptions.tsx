import { useAtomSet, useAtomValue } from "@effect/atom-react"
import {
  eventKindWords,
  referenceText,
  type ScheduleSubject,
  type Subscription,
} from "@glass/contracts"
import { Duration, Match, Option } from "effect"
import { AsyncResult } from "effect/reactivity"
import { AlarmClock, BellRing, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { dueText } from "./dueText"
import { firstLine } from "./firstLine"
import { endSubscriptionAtom, subscriptionsAtom } from "./threadsArea"

interface Shown {
  readonly label: string
  readonly detail: string
  readonly endLabel: string
  readonly icon: typeof BellRing
}

const repeatsText = (when: ScheduleSubject["when"]) =>
  Match.valueTags(when, {
    Once: () => [],
    Every: ({ interval }) => [`Every ${Duration.format(interval)}`],
    Cron: ({ line }) => [`Cron ${line}`],
  })

const shownAs = ({ subject, kinds, note, nextDue }: Subscription): Shown | null =>
  Match.valueTags(subject, {
    PullRequest: ({ pullRequest }) => {
      const label = referenceText(pullRequest)

      return {
        label,
        detail: kinds.map((kind) => eventKindWords[kind]).join(", "),
        endLabel: `End the Subscription to ${label}`,
        icon: BellRing,
      }
    },
    Schedule: ({ when }) => {
      const label = firstLine(note)

      return {
        label,
        detail: [...repeatsText(when), ...(nextDue === undefined ? [] : [dueText(nextDue)])].join(
          " · ",
        ),
        endLabel: `End the Schedule ${label}`,
        icon: AlarmClock,
      }
    },
    Thread: () => null,
    AgentReview: () => null,
  })

export function ThreadSubscriptions(props: { threadId: string }) {
  const subscriptions = Option.getOrUndefined(
    AsyncResult.value(useAtomValue(subscriptionsAtom(props.threadId))),
  )

  const end = useAtomSet(endSubscriptionAtom(props.threadId))

  const shown = (subscriptions ?? []).flatMap((subscription) => {
    const as = shownAs(subscription)

    return as === null ? [] : [{ subscription, ...as }]
  })

  if (shown.length === 0) return null

  return (
    <>
      <div className="-mx-1 my-1 border-t" />
      <ul aria-label="Subscriptions">
        {shown.map(({ subscription, label, detail, endLabel, icon: Icon }) => (
          <li key={subscription.id} className="flex items-start gap-2 px-2 py-1 text-xs">
            <Icon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
            <div className="min-w-0 flex-1">
              <div className="truncate">{label}</div>
              <div className="text-muted-foreground">{detail}</div>
            </div>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={endLabel}
              onClick={() => end(subscription.id)}
            >
              <X aria-hidden />
            </Button>
          </li>
        ))}
      </ul>
    </>
  )
}
