import {
  type BackgroundWork,
  type Event,
  type Turn,
  type TurnEnd,
  type TurnPart,
  type UpdatedSubscription,
  referenceText,
} from "@glass/contracts"
import { cn } from "cn"
import { Array as Arr, DateTime, Equivalence, Match, Predicate } from "effect"
import {
  Bell,
  Bot,
  CircleCheck,
  CirclePause,
  CircleStop,
  CircleX,
  LoaderCircle,
  SquareTerminal,
  Unplug,
} from "lucide-react"
import { memo, type ReactNode, use, useCallback, useMemo, useState } from "react"
import { Button } from "@/components/ui/button"
import { Message, MessageContent, MessageGroup } from "@/components/ui/message"
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@/components/ui/message-scroller"
import { Trace, TraceIcon, TraceLine, TraceTitle } from "@/components/ui/trace"
import { BackgroundToolCalls, callStatus, toolCallsOf, TurnParts } from "./TurnParts"
import { sentFrom, UserMessage } from "./UserMessage"
import { threadColumn } from "./threadColumn"
import { InBackground } from "./inBackground"
import { type RailTurn, TurnRail, turnPeek } from "./TurnRail"
import { firstLine } from "./firstLine"
import { plural } from "./plural"

export function Transcript(props: {
  turns: ReadonlyArray<Turn>
  earlierTurns: number
  onShowEarlier: (before: string) => void
  status: string | null
  above?: ReactNode
  latestOnly?: boolean
}) {
  const [revealed, setRevealed] = useState(!props.latestOnly)
  const chains = useMemo(() => chainsOf(props.turns), [props.turns])
  const many = chains.length > 1 || props.earlierTurns > 0
  const collapsed = !revealed && many
  const background = use(InBackground)
  const backgroundCalls = use(BackgroundToolCalls)
  const railed = revealed && many && !background
  const shown = collapsed ? chains.slice(-1) : chains
  const before = props.turns[0]?.id
  const { onShowEarlier } = props

  const showEarlier = useCallback(() => {
    if (before !== undefined) onShowEarlier(before)
  }, [before, onShowEarlier])

  const showEarlierWhenSeen = useCallback(
    (element: HTMLButtonElement | null) => {
      if (element === null || globalThis.IntersectionObserver === undefined) return undefined

      const observer = new IntersectionObserver(([entry]) => {
        if (entry?.isIntersecting) showEarlier()
      })

      observer.observe(element)

      return () => observer.disconnect()
    },
    [showEarlier],
  )

  return (
    <MessageScrollerProvider autoScroll scrollPreviousItemPeek={turnPeek}>
      <section aria-label="Transcript" className="flex min-h-0 flex-1 flex-col">
        <MessageScroller className="min-h-0 flex-1">
          <MessageScrollerViewport className="px-6 py-4">
            <MessageScrollerContent className={cn(threadColumn, "w-full")}>
              {props.above}
              {collapsed ? (
                <div className="text-center">
                  <Button variant="ghost" size="sm" onClick={() => setRevealed(true)}>
                    Show earlier Turns
                  </Button>
                </div>
              ) : (
                props.earlierTurns > 0 && (
                  <div className="text-center">
                    <Button
                      ref={showEarlierWhenSeen}
                      variant="ghost"
                      size="sm"
                      onClick={showEarlier}
                    >
                      Show earlier Turns
                    </Button>
                  </div>
                )
              )}
              {shown.map((chain) => (
                <TurnChain
                  key={chain[0].id}
                  turns={chain}
                  latest={chain === shown.at(-1)}
                  status={chain === shown.at(-1) ? props.status : null}
                />
              ))}
            </MessageScrollerContent>
          </MessageScrollerViewport>
          <MessageScrollerButton />
          {railed && (
            <TurnRail
              turns={railTurnsOf(chains, props.status, backgroundCalls)}
              earlierTurns={props.earlierTurns}
              onShowEarlier={showEarlier}
            />
          )}
        </MessageScroller>
      </section>
    </MessageScrollerProvider>
  )
}

const eventText = (event: Event) =>
  Match.valueTags(event, {
    ChecksFailed: ({ checks }) => plural(checks.length, "check failed", "checks failed"),
    ChecksPassed: () => "checks passed",
    ReviewFeedback: ({ reviewThreads }) =>
      plural(
        reviewThreads.length,
        "Review thread waits for a reply",
        "Review threads wait for a reply",
      ),
    ChangesRequested: ({ reviewers }) => `${reviewers.join(", ")} requested changes`,
    MergeConflict: () => "a merge conflict",
    MergeConflictCleared: () => "merge conflict cleared",
    PullRequestMerged: () => "merged",
    PullRequestClosed: () => "closed",
    ThreadFinished: () => "finished",
    ThreadFailed: () => "failed",
    ThreadAsked: () => "asks a Question",
    ThreadWaiting: () => "is waiting on you",
    ThreadPullRequestMerged: ({ pullRequest }) => `${referenceText(pullRequest)} merged`,
    ThreadPullRequestClosed: ({ pullRequest }) => `${referenceText(pullRequest)} closed`,
    AgentReviewFinished: () => "finished",
    AgentReviewFailed: () => "failed",
    ScheduleDue: ({ late }) => (late ? "came due late" : "came due"),
  })

const subjectText = ({ subject, note, events }: UpdatedSubscription) =>
  Match.valueTags(subject, {
    PullRequest: ({ pullRequest }) => referenceText(pullRequest),
    AgentReview: ({ pullRequest }) => `Agent review on ${referenceText(pullRequest)}`,
    Thread: () =>
      events.flatMap(({ event }) => ("name" in event ? [event.name] : [])).at(-1) ?? "A Thread",
    Schedule: () => firstLine(note),
  })

function UpdateMessage(props: { subscriptions: ReadonlyArray<UpdatedSubscription> }) {
  return (
    <Message align="end">
      <MessageContent>
        <ul
          aria-label="Update from Glass"
          className="flex flex-col gap-1 self-end text-sm text-muted-foreground"
        >
          {props.subscriptions.map((updated) => (
            <li key={updated.subscriptionId} className="flex items-center gap-1.5">
              <Bell aria-hidden className="size-3.5 shrink-0" />
              <span>
                {subjectText(updated)}:{" "}
                {updated.events.map(({ event }) => eventText(event)).join(", ")}
              </span>
            </li>
          ))}
        </ul>
      </MessageContent>
    </Message>
  )
}

const backgroundKindText: Record<BackgroundWork["kind"], string> = {
  subagent: "Subagent",
  command: "Command",
}

const backgroundOutcomeText: Record<BackgroundWork["outcome"], string> = {
  completed: "finished",
  failed: "failed",
  stopped: "was stopped",
}

const backgroundWorkText = ({ kind, description, outcome }: BackgroundWork) =>
  `${backgroundKindText[kind]} ${description} ${backgroundOutcomeText[outcome]}`

function BackgroundWorkEndedLines(props: { work: ReadonlyArray<BackgroundWork> }) {
  return (
    <Trace>
      {props.work.map((work, index) => (
        <TraceLine key={index} status={work.outcome === "failed" ? "error" : undefined}>
          <TraceIcon>{work.kind === "subagent" ? <Bot /> : <SquareTerminal />}</TraceIcon>
          <TraceTitle className="whitespace-normal">{backgroundWorkText(work)}</TraceTitle>
        </TraceLine>
      ))}
    </Trace>
  )
}

function TurnMessage(props: { turn: Turn }) {
  const { turn } = props

  if (Predicate.isTagged(turn.context, "Update"))
    return <UpdateMessage subscriptions={turn.context.subscriptions} />

  if (Predicate.isTagged(turn.context, "BackgroundWorkEnded")) return null

  if (turn.context?._tag === "AgentReview") return null

  return (
    <UserMessage
      message={turn.message}
      images={turn.images}
      feedback={turn.feedback}
      label={sentFrom(turn.context)}
    />
  )
}

type Chain = Arr.NonEmptyReadonlyArray<Turn>

const startedOnItsOwn = (turn: Turn) =>
  Predicate.isTagged(turn.context, "BackgroundWorkEnded") ||
  (turn.context === null && turn.message === "" && turn.images.length === 0)

const chainsOf = (turns: ReadonlyArray<Turn>) =>
  turns.reduce<Array<Chain>>((chains, turn) => {
    const last = chains.at(-1)

    if (last !== undefined && startedOnItsOwn(turn)) chains[chains.length - 1] = [...last, turn]
    else chains.push([turn])

    return chains
  }, [])

const messageLabel = (turn: Turn) => {
  const line = firstLine(turn.message)

  return line !== "" ? line : turn.images.length > 0 ? "Image" : "Continued on its own"
}

const turnLabel = (turn: Turn) =>
  turn.context === null
    ? messageLabel(turn)
    : Match.valueTags(turn.context, {
        PullRequest: () => messageLabel(turn),
        Thread: () => messageLabel(turn),
        StartedByLead: () => messageLabel(turn),
        Update: ({ subscriptions }) =>
          `Update from Glass: ${subscriptions.map(subjectText).join(", ")}`,
        AgentReview: () => "Agent review",
        BackgroundWorkEnded: ({ work }) => work.map(backgroundWorkText).join(", "),
      })

const replyOf = (parts: ReadonlyArray<TurnPart>) => {
  const reply = parts
    .findLast((part) => Predicate.isTagged(part, "Text"))
    ?.text.slice(0, 600)
    .replace(/\s+/g, " ")
    .trim()

  return reply === undefined || reply === "" ? null : reply
}

const railTurnsOf = (
  chains: ReadonlyArray<Chain>,
  status: string | null,
  backgroundCalls: ReadonlySet<string>,
) =>
  chains.map((chain, index): RailTurn => {
    const first = Arr.headNonEmpty(chain)
    const parts = chain.flatMap((turn) => turn.parts)

    const ending = endingOf(
      first.sentAt,
      Arr.lastNonEmpty(chain).ended,
      parts,
      index === chains.length - 1 ? status : null,
      backgroundCalls,
    )

    return {
      id: first.id,
      label: turnLabel(first),
      reply: replyOf(parts),
      ending: ending.title,
      running: ending.look === "Working" || ending.look === "StillRunning",
    }
  })

const sameTurns = Arr.makeEquivalence(Equivalence.strictEqual<Turn>())

function ChainedTurn(props: { turn: Turn; last: boolean }) {
  const { turn } = props

  return (
    <>
      {Predicate.isTagged(turn.context, "BackgroundWorkEnded") && (
        <BackgroundWorkEndedLines work={turn.context.work} />
      )}
      <TurnParts parts={turn.parts} />
      {!props.last && turn.ended !== null && !Predicate.isTagged(turn.ended.ending, "Done") && (
        <Trace>
          <TurnEnding sentAt={turn.sentAt} ended={turn.ended} parts={turn.parts} status={null} />
        </Trace>
      )}
    </>
  )
}

const TurnChain = memo(
  function TurnChain(props: { turns: Chain; latest: boolean; status: string | null }) {
    const { turns } = props
    const first = Arr.headNonEmpty(turns)
    const last = Arr.lastNonEmpty(turns)

    return (
      <MessageScrollerItem messageId={first.id} scrollAnchor exactHeight={props.latest}>
        <MessageGroup className="gap-4">
          <TurnMessage turn={first} />
          <Message>
            <MessageContent>
              {turns.map((turn) => (
                <ChainedTurn key={turn.id} turn={turn} last={turn === last} />
              ))}
              <Trace>
                <TurnEnding
                  sentAt={first.sentAt}
                  ended={last.ended}
                  parts={turns.flatMap((turn) => turn.parts)}
                  status={props.status}
                />
              </Trace>
            </MessageContent>
          </Message>
        </MessageGroup>
      </MessageScrollerItem>
    )
  },
  (before, after) =>
    before.latest === after.latest &&
    before.status === after.status &&
    sameTurns(before.turns, after.turns),
)

const elapsed = (sentAt: DateTime.Utc, ended: TurnEnd) => {
  const seconds = Math.round(
    (DateTime.toEpochMillis(ended.at) - DateTime.toEpochMillis(sentAt)) / 1000,
  )

  return (
    <time dateTime={`PT${seconds}S`}>
      {seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`}
    </time>
  )
}

type Ending = {
  look: "Working" | "StillRunning" | TurnEnd["ending"]["_tag"]
  title: ReactNode
}

const endingOf = (
  sentAt: DateTime.Utc,
  ended: TurnEnd | null,
  parts: ReadonlyArray<TurnPart>,
  status: string | null,
  inBackground: ReadonlySet<string>,
): Ending => {
  if (ended === null) return { look: "Working", title: `${status ?? "Working"}…` }

  const duration = elapsed(sentAt, ended)

  if (
    Predicate.isTagged(ended.ending, "Done") &&
    toolCallsOf(parts).some((call) => callStatus(call, inBackground) === "background")
  )
    return {
      look: "StillRunning",
      title: <>Replied in {duration}, still running in the background…</>,
    }

  return {
    look: ended.ending._tag,
    title: Match.valueTags(ended.ending, {
      Done: () => <>Done in {duration}</>,
      Failed: ({ reason }) => (
        <>
          Failed after {duration}: {reason}
        </>
      ),
      Stopped: () => <>Stopped after {duration}</>,
      CutOff: () => <>Cut off after {duration} when Glass lost the Thread</>,
      Interrupted: () => "Interrupted when Glass quit",
    }),
  }
}

const endingLooks: Record<
  Ending["look"],
  { icon: ReactNode; status: "running" | "error" | undefined }
> = {
  Working: { icon: <LoaderCircle className="animate-spin" />, status: "running" },
  StillRunning: { icon: <LoaderCircle className="animate-spin" />, status: "running" },
  Done: { icon: <CircleCheck />, status: undefined },
  Failed: { icon: <CircleX />, status: "error" },
  Stopped: { icon: <CircleStop />, status: undefined },
  CutOff: { icon: <Unplug />, status: "error" },
  Interrupted: { icon: <CirclePause />, status: undefined },
}

function TurnEnding(props: {
  sentAt: DateTime.Utc
  ended: TurnEnd | null
  parts: ReadonlyArray<TurnPart>
  status: string | null
}) {
  const ending = endingOf(
    props.sentAt,
    props.ended,
    props.parts,
    props.status,
    use(BackgroundToolCalls),
  )

  const { icon, status } = endingLooks[ending.look]

  return ending.look === "Failed" ? (
    <TraceLine status="error" role="alert" className="items-start">
      <TraceIcon className="mt-0.5">{icon}</TraceIcon>
      <span className="min-w-0 whitespace-normal">{ending.title}</span>
    </TraceLine>
  ) : (
    <TraceLine status={status}>
      <TraceIcon>{icon}</TraceIcon>
      <TraceTitle>{ending.title}</TraceTitle>
    </TraceLine>
  )
}
