import { useAtomSet, useAtomValue } from "@effect/atom-react"
import {
  defaultSubscriptionKinds,
  eventKindWords,
  type PullRequestRef,
  referenceText,
  sameReference,
  type Subscription,
  type ThreadPullRequest,
} from "@glass/contracts"
import { cn } from "cn"
import { Array as Arr, Exit, Match, Option, Predicate } from "effect"
import { AsyncResult } from "effect/reactivity"
import { AlarmClock, BellOff, BellRing, X } from "lucide-react"
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Toggle } from "@/components/ui/toggle"
import { toast } from "@/components/ui/toast"
import { Tooltip, TooltipContent, TooltipHint, TooltipTrigger } from "@/components/ui/tooltip"
import { scheduleText } from "./scheduleText"
import { problemOf, problemText } from "./problems"
import { isOpen } from "./ThreadPullRequest"
import { endSubscriptionAtom, subscribeToPullRequestAtom, subscriptionsAtom } from "./threadsArea"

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

const kindWords = (kinds: Subscription["kinds"]) =>
  kinds.map((kind) => eventKindWords[kind]).join(", ")

const shownAs = (subscription: Subscription): ReadonlyArray<Shown> =>
  Match.valueTags(subscription.subject, {
    PullRequest: ({ pullRequest }) => {
      const label = referenceText(pullRequest)

      return [
        {
          subscription,
          label,
          detail: kindWords(subscription.kinds),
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

const useSubscriptions = (threadId: string): ReadonlyArray<Subscription> | undefined =>
  Option.getOrUndefined(AsyncResult.value(useAtomValue(subscriptionsAtom(threadId))))

const isAbout = ({ subject }: Subscription, pullRequest: PullRequestRef) =>
  Predicate.isTagged(subject, "PullRequest") && sameReference(subject.pullRequest, pullRequest)

export function PullRequestSubscriptionToggle(props: { pullRequest: ThreadPullRequest }) {
  const { threadId, ref } = props.pullRequest
  const subscriptions = useSubscriptions(threadId)
  const subscription = subscriptions?.find((candidate) => isAbout(candidate, ref))
  const subscribe = useAtomSet(subscribeToPullRequestAtom(threadId), { mode: "promiseExit" })
  const end = useAtomSet(endSubscriptionAtom(threadId), { mode: "promiseExit" })
  const [saving, setSaving] = useState(false)
  const Icon = subscription === undefined ? BellOff : BellRing

  const change = async () => {
    setSaving(true)
    const exit = await (subscription === undefined ? subscribe(ref) : end(subscription.id))
    setSaving(false)

    if (Exit.isFailure(exit))
      toast({
        type: "error",
        title: `Couldn't change the Subscription to #${ref.number}`,
        description: problemText(problemOf(exit.cause)),
      })
  }

  return (
    <TooltipHint
      content={
        subscription === undefined
          ? `Tell this Thread about ${kindWords(defaultSubscriptionKinds)}`
          : `Tells this Thread about ${kindWords(subscription.kinds)}`
      }
    >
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
    </TooltipHint>
  )
}

const toggleSaysItAll = (
  subscription: Subscription,
  pullRequests: ReadonlyArray<ThreadPullRequest>,
) =>
  hasDefaultKinds(subscription) &&
  pullRequests.some((pullRequest) => isOpen(pullRequest) && isAbout(subscription, pullRequest.ref))

export function ThreadSubscriptions(props: {
  threadId: string
  pullRequests: ReadonlyArray<ThreadPullRequest>
}) {
  const subscriptions = useSubscriptions(props.threadId) ?? []

  const end = useAtomSet(endSubscriptionAtom(props.threadId))

  const shown = subscriptions
    .filter((subscription) => !toggleSaysItAll(subscription, props.pullRequests))
    .flatMap(shownAs)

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
