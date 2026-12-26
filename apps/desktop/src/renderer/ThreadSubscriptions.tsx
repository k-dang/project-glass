import { RegistryContext, useAtomValue } from "@effect/atom-react"
import {
  type PullRequestRef,
  referenceText,
  sameReference,
  type Subscription,
  type ThreadPullRequest,
} from "@glass/contracts"
import { cn } from "cn"
import { DateTime, Match, Option, Predicate } from "effect"
import { AsyncResult } from "effect/reactivity"
import { AlarmClock, BellOff, BellRing, X } from "lucide-react"
import { useContext, useState } from "react"
import { Button } from "@/components/ui/button"
import { Toggle } from "@/components/ui/toggle"
import { changeOrToast } from "./changeOrToast"
import { scheduleText } from "./scheduleText"
import { isOpen } from "./ThreadPullRequest"
import { endSubscription, subscriptionsAtom } from "./threadsArea"

interface Shown {
  readonly subscription: Subscription
  readonly label: string
  readonly detail?: string
  readonly fullName: string
  readonly icon: typeof BellRing
}

const shownAs = (subscription: Subscription): ReadonlyArray<Shown> =>
  Match.valueTags(subscription.subject, {
    PullRequest: ({ pullRequest }) => {
      const label = referenceText(pullRequest)

      return [
        {
          subscription,
          label,
          fullName: `the Subscription to ${label}`,
          icon: BellRing,
        },
      ]
    },
    ChecksWait: ({ pullRequest, head, deadline }) => {
      const label = `Checks at ${head.slice(0, 7)}`

      return [
        {
          subscription,
          label,
          icon: BellRing,
          detail: `${referenceText(pullRequest)} · Until ${DateTime.toDateUtc(deadline).toLocaleString()} · ${subscription.note}`,
          fullName: `the wait for checks on ${referenceText(pullRequest)} at ${head.slice(0, 7)}`,
        },
      ]
    },
    Schedule: (schedule) => {
      const { label, fullName, details } = scheduleText(
        schedule,
        subscription.note,
        subscription.nextDue,
      )

      return [
        {
          subscription,
          label,
          detail: details.join(" · "),
          fullName,
          icon: AlarmClock,
        },
      ]
    },
    Thread: () => [],
    AgentReview: () => [],
  })

const useSubscriptions = (threadId: string): ReadonlyArray<Subscription> | undefined =>
  Option.getOrUndefined(AsyncResult.value(useAtomValue(subscriptionsAtom(threadId))))

const isAbout = ({ subject }: Subscription, pullRequest: PullRequestRef) =>
  Predicate.isTagged(subject, "PullRequest") && sameReference(subject.pullRequest, pullRequest)

export function PullRequestSubscriptionToggle(props: { pullRequest: ThreadPullRequest }) {
  const { threadId, ref } = props.pullRequest
  const subscriptions = useSubscriptions(threadId)
  const subscription = subscriptions?.find((candidate) => isAbout(candidate, ref))
  const registry = useContext(RegistryContext)
  const [saving, setSaving] = useState(false)
  const Icon = subscription === undefined ? BellOff : BellRing

  const change = async () => {
    setSaving(true)
    await changeOrToast(
      registry,
      (backend) =>
        subscription === undefined
          ? backend.SubscribeToPullRequest({ threadId, pullRequest: ref })
          : backend.EndSubscription({ subscriber: threadId, subscriptionId: subscription.id }),
      `Couldn't change the Subscription to #${ref.number}`,
    )
    setSaving(false)
  }

  return (
    <Toggle
      size="sm"
      className="min-w-7 shrink-0 px-0 text-muted-foreground aria-pressed:bg-transparent aria-pressed:text-foreground"
      aria-label={`Subscribe this Thread to #${ref.number}`}
      pressed={subscription !== undefined}
      disabled={saving || subscriptions === undefined}
      onPressedChange={() => void change()}
    >
      <Icon aria-hidden />
    </Toggle>
  )
}

export function ThreadSubscriptions(props: {
  threadId: string
  pullRequests: ReadonlyArray<ThreadPullRequest>
}) {
  const subscriptions = useSubscriptions(props.threadId) ?? []

  const registry = useContext(RegistryContext)

  const withToggle = props.pullRequests.filter(isOpen)

  const shown = subscriptions
    .filter((subscription) => !withToggle.some(({ ref }) => isAbout(subscription, ref)))
    .flatMap(shownAs)

  if (shown.length === 0) return null

  return (
    <>
      <div className="-mx-1 my-1 border-t" />
      <ul aria-label="Subscriptions">
        {shown.map(({ subscription, label, detail, fullName, icon: Icon }) => (
          <li
            key={subscription.id}
            className={cn(
              "flex gap-2 px-2 text-xs",
              detail === undefined ? "h-7 items-center" : "items-start py-1",
            )}
          >
            <Icon
              aria-hidden
              className={cn(
                "size-3.5 shrink-0 text-muted-foreground",
                detail !== undefined && "mt-0.5",
              )}
            />
            <div className="min-w-0 flex-1">
              <div className="truncate">{label}</div>
              {detail !== undefined && <div className="text-muted-foreground">{detail}</div>}
            </div>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={`End ${fullName}`}
              onClick={() =>
                void endSubscription(
                  registry,
                  { subscriber: props.threadId, subscriptionId: subscription.id },
                  fullName,
                )
              }
            >
              <X aria-hidden />
            </Button>
          </li>
        ))}
      </ul>
    </>
  )
}
