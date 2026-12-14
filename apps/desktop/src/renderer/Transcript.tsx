import { type BackgroundWork, type Turn, type TurnEnd, type TurnPart } from "@glass/contracts"
import { cn } from "cn"
import { Array as Arr, DateTime, Equivalence, Match, Predicate } from "effect"
import {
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
import { BackgroundToolCalls, callStatus, toolCallsOf } from "./toolCalls"
import { TurnParts } from "./TurnParts"
import { sentFrom, UserMessage } from "./UserMessage"
import { threadColumn } from "./threadColumn"
import type { LeadThread } from "./Leads"
import {
  type Chain,
  LeadUpdate,
  LeadName,
  LeadReply,
  BackgroundUpdates,
  transcriptRows,
} from "./LeadUpdates"
import { UpdateMessage, subjectText } from "./UpdateMessage"
import { elapsed } from "./turnDuration"
import { InBackground } from "./inBackground"
import { type RailTurn, TurnRail, turnPeek } from "./TurnRail"
import { firstLine } from "./firstLine"

export function Transcript(props: {
  turns: ReadonlyArray<Turn>
  earlierTurns: number
  onShowEarlier: (before: string) => void
  status: string | null
  above?: ReactNode
  lead?: LeadThread | null
  latestOnly?: boolean
  waitingInInbox?: boolean
}) {
  const [revealed, setRevealed] = useState(!props.latestOnly)
  const chains = useMemo(() => chainsOf(props.turns), [props.turns])
  const many = chains.length > 1 || props.earlierTurns > 0
  const collapsed = !revealed && many
  const background = use(InBackground)
  const backgroundCalls = use(BackgroundToolCalls)

  const shown = collapsed ? chains.slice(-1) : chains
  const rows = transcriptRows(shown, props.lead, backgroundCalls)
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
              {rows.map((row) => {
                const latest = row === rows.at(-1)

                if ("chain" in row)
                  return (
                    <TurnChain
                      key={row.chain[0].id}
                      lead={props.lead ?? null}
                      turns={row.chain}
                      latest={latest}
                      hideEnding={latest && props.waitingInInbox === true}
                      status={latest ? props.status : null}
                    />
                  )
                const id = "reply" in row ? row.reply.id : row.background[0].id

                return (
                  <MessageScrollerItem
                    key={id}
                    messageId={id}
                    scrollAnchor={false}
                    completed
                    exactHeight={latest}
                  >
                    {"reply" in row ? (
                      <LeadReply turn={row.reply} lead={row.lead} />
                    ) : (
                      <BackgroundUpdates turns={row.background} />
                    )}
                  </MessageScrollerItem>
                )
              })}
            </MessageScrollerContent>
          </MessageScrollerViewport>
          <MessageScrollerButton />
          {revealed && (rows.length > 1 || props.earlierTurns > 0) && !background && (
            <TurnRail
              turns={railTurnsOf(rows, props.status, backgroundCalls)}
              earlierTurns={props.earlierTurns}
              onShowEarlier={showEarlier}
            />
          )}
        </MessageScroller>
      </section>
    </MessageScrollerProvider>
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

function TurnMessage(props: { turn: Turn; lead: LeadThread | null }) {
  const { turn } = props

  if (Predicate.isTagged(turn.context, "Update"))
    return props.lead ? (
      <LeadUpdate {...turn.context} />
    ) : (
      <UpdateMessage subscriptions={turn.context.subscriptions} />
    )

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
        AgentMessage: () => messageLabel(turn),
        StartedByLead: () => messageLabel(turn),
        Update: ({ subscriptions }) =>
          subscriptions.length === 0
            ? "Merge review"
            : `Update from Glass: ${subscriptions.map(subjectText).join(", ")}`,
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
  rows: ReturnType<typeof transcriptRows>,
  status: string | null,
  backgroundCalls: ReadonlySet<string>,
) =>
  rows.map((row, index): RailTurn => {
    if (!("chain" in row)) {
      const turn = "reply" in row ? row.reply : row.background[0]

      return {
        id: turn.id,
        label: "reply" in row ? row.lead.name : "Background updates",
        reply: replyOf(turn.reply),
        ending: elapsed(turn.sentAt, turn.ended),
        running: false,
      }
    }

    const { chain } = row
    const first = Arr.headNonEmpty(chain)
    const parts = chain.flatMap((turn) => turn.parts)

    const ending = endingOf(
      first.sentAt,
      Arr.lastNonEmpty(chain).ended,
      parts,
      index === rows.length - 1 ? status : null,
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
  function TurnChain(props: {
    turns: Chain
    lead: LeadThread | null
    latest: boolean
    hideEnding: boolean
    status: string | null
  }) {
    const { turns } = props
    const first = Arr.headNonEmpty(turns)
    const last = Arr.lastNonEmpty(turns)

    return (
      <MessageScrollerItem
        messageId={first.id}
        completed={last.ended !== null}
        scrollAnchor={!props.lead || !Predicate.isTagged(first.context, "Update")}
        exactHeight={props.latest}
      >
        <MessageGroup className="gap-4">
          <TurnMessage turn={first} lead={props.lead} />
          <Message>
            <MessageContent>
              {props.lead && (
                <div className="mb-1.5">
                  <LeadName lead={props.lead} />
                </div>
              )}
              {turns.map((turn) => (
                <ChainedTurn key={turn.id} turn={turn} last={turn === last} />
              ))}
              {!props.hideEnding && (
                <Trace>
                  <TurnEnding
                    sentAt={first.sentAt}
                    ended={last.ended}
                    parts={turns.flatMap((turn) => turn.parts)}
                    status={props.status}
                  />
                </Trace>
              )}
            </MessageContent>
          </Message>
        </MessageGroup>
      </MessageScrollerItem>
    )
  },
  (before, after) =>
    before.lead === after.lead &&
    before.latest === after.latest &&
    before.hideEnding === after.hideEnding &&
    before.status === after.status &&
    sameTurns(before.turns, after.turns),
)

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
