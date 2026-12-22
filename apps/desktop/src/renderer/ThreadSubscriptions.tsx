import { useAtomSet, useAtomValue } from "@effect/atom-react"
import {
  defaultSubscriptionKinds,
  eventKindWords,
  referenceText,
  type Subscription,
} from "@glass/contracts"
import { cn } from "cn"
import { Array as Arr, Match, Option } from "effect"
import { AsyncResult } from "effect/reactivity"
import { AlarmClock, BellRing, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { scheduleText } from "./scheduleText"
import { endSubscriptionAtom, subscriptionsAtom } from "./threadsArea"

interface Shown {
  readonly subscription: Subscription
  readonly label: string
  readonly detail: string
  readonly folded: boolean
  readonly endLabel: string
  readonly icon: typeof BellRing
}

const hasDefaultKinds = ({ kinds }: Subscription) =>
  kinds.length === defaultSubscriptionKinds.length &&
  Arr.difference(kinds, defaultSubscriptionKinds).length === 0

const shownAs = (subscription: Subscription): ReadonlyArray<Shown> =>
  Match.valueTags(subscription.subject, {
    PullRequest: ({ pullRequest }) => {
      const label = referenceText(pullRequest)

      return [
        {
          subscription,
          label,
          detail: subscription.kinds.map((kind) => eventKindWords[kind]).join(", "),
          folded: hasDefaultKinds(subscription),
          endLabel: `End the Subscription to ${label}`,
          icon: BellRing,
        },
      ]
    },
    Schedule: (schedule) => {
      const { label, endLabel, details } = scheduleText(
        schedule,
        subscription.note,
        subscription.nextDue,
      )

      return [
        {
          subscription,
          label,
          detail: details.join(" · "),
          folded: false,
          endLabel,
          icon: AlarmClock,
        },
      ]
    },
    Thread: () => [],
    AgentReview: () => [],
  })

export function ThreadSubscriptions(props: { threadId: string }) {
  const subscriptions = Option.getOrUndefined(
    AsyncResult.value(useAtomValue(subscriptionsAtom(props.threadId))),
  )

  const end = useAtomSet(endSubscriptionAtom(props.threadId))

  const shown = (subscriptions ?? []).flatMap(shownAs)

  if (shown.length === 0) return null

  return (
    <>
      <div className="-mx-1 my-1 border-t" />
      <ul aria-label="Subscriptions">
        {shown.map(({ subscription, label, detail, folded, endLabel, icon: Icon }) => (
          <li
            key={subscription.id}
            className={cn(
              "flex gap-2 px-2 text-xs",
              folded ? "h-7 items-center" : "items-start py-1",
            )}
          >
            <Icon
              aria-hidden
              className={cn("size-3.5 shrink-0 text-muted-foreground", !folded && "mt-0.5")}
            />
            <div className="min-w-0 flex-1">
              {folded ? (
                <Tooltip>
                  <TooltipTrigger render={<div className="truncate" />}>{label}</TooltipTrigger>
                  <TooltipContent>{detail}</TooltipContent>
                </Tooltip>
              ) : (
                <>
                  <div className="truncate">{label}</div>
                  <div className="text-muted-foreground">{detail}</div>
                </>
              )}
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
