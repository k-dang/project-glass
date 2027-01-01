import { useAtomValue } from "@effect/atom-react"
import {
  isFromAgent,
  holdsTurn,
  isAsync,
  isRequestPart,
  type SetupRun,
  startedOnItsOwn,
  type Turn,
  type TurnEnd,
  type TurnPart,
} from "@glass/contracts"
import { cn } from "cn"
import { Array as Arr, DateTime, Equivalence, Match, Predicate } from "effect"
import { CircleCheck, CircleEllipsis, CirclePause, CircleStop, CircleX, Unplug } from "lucide-react"
import {
  memo,
  type ReactNode,
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react"
import { Button } from "@/components/ui/button"
import { Message, MessageContent, MessageGroup } from "@/components/ui/message"
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
  useMessageScroller,
} from "@/components/ui/message-scroller"
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@/components/ui/trace"
import {
  BackgroundToolCalls,
  callStatus,
  emptyBackgroundToolCallsAtom,
  toolCallsOf,
  useAnyToolCallInBackground,
} from "./toolCalls"
import { MessageFromAgent, TurnParts, useIsShown } from "./TurnParts"
import { sentFrom, UserMessage } from "./UserMessage"
import { waitingLook } from "./standing"
import { threadColumn } from "./threadColumn"
import type { ThreadWithLead } from "./Leads"
import { LeadHandoff } from "./LeadHandoff"
import { ContextHandoffLine, contextHandoffs } from "./ContextHandoffLine"
import {
  type Chain,
  LeadUpdate,
  LeadName,
  LeadReply,
  answeredText,
  BackgroundUpdate,
  BackgroundUpdates,
  type Row,
  transcriptRows,
} from "./LeadUpdates"
import { TurnHighlights } from "./HighlightCards"
import { UpdateMessage, subjectText } from "./UpdateMessage"
import { plural } from "./plural"
import { elapsed } from "./turnDuration"
import { InBackground } from "./inBackground"
import { type RailTurn, TurnRail } from "./TurnRail"
import { FailedLine } from "./FailedLine"
import { firstLine } from "./firstLine"
import { readableText } from "./Mentions"
import { QuoteReveal, soughtQuoteAtom } from "./quoteSource"
import { RevealsHidden } from "@/components/ui/collapsible"
import { useThreadAtoms } from "./thread"
import { BackgroundWorkEndedLines, backgroundWorkText } from "./BackgroundWorkEnded"
import { SetupLine } from "./SetupLine"
import { backendReachableAtom } from "./backend"
import { type JustSent, placeJustSent } from "./sentMessages"

const FIRST_ROWS = 3

const FEW_ROWS = 10

const useHasPainted = (ready: boolean) => {
  const [painted, setPainted] = useState(false)

  useEffect(() => {
    if (!ready) return undefined
    let timer: ReturnType<typeof setTimeout> | undefined

    const frame = requestAnimationFrame(() => {
      timer = setTimeout(() => setPainted(true))
    })

    return () => {
      cancelAnimationFrame(frame)
      clearTimeout(timer)
    }
  }, [ready])

  return painted
}

export function Transcript(props: {
  turns: ReadonlyArray<Turn>
  earlierTurns: number
  onShowEarlier: (before: string) => void
  status: string | null
  backgroundTaskCount?: number
  setup?: SetupRun | null
  above?: ReactNode
  lead?: ThreadWithLead | null
  narrow?: boolean
  justSent?: ReadonlyArray<JustSent>
}) {
  const background = use(InBackground)
  const backgroundCallsAtom = use(BackgroundToolCalls)

  const backgroundCalls = useAtomValue(
    props.lead ? backgroundCallsAtom : emptyBackgroundToolCallsAtom,
  )

  const { backgroundTaskCount = 0 } = props
  const isShown = useIsShown()
  const sent = placeJustSent(props.justSent ?? [], props.turns.at(-1)?.ended === null)
  const sentTurn = sent.turn
  const chains = chainsOf(sentTurn === undefined ? props.turns : [...props.turns, sentTurn])
  const rows = transcriptRows(chains, props.lead, backgroundCalls, isShown)
  const handoffs = contextHandoffs(props.turns)
  const sought = useAtomValue(soughtQuoteAtom(useThreadAtoms().composerKey))

  const hasPainted = useHasPainted(rows.length > 0)
  const showsAll = hasPainted || rows.length <= FEW_ROWS || sought !== null

  const soughtRow =
    sought && rows.find((row) => turnsOf(row).some(({ id }) => id === sought.rowTurnId))

  const section = useRef<HTMLElement>(null)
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
    <MessageScrollerProvider
      autoScroll
      defaultScrollPosition={rows.length === 0 ? "start" : "end"}
      scrollEdgeThreshold={24}
      scrollMargin={16}
    >
      <ScrollToSent sent={sent.steers.at(-1) ?? sentTurn} />
      {sought !== null && props.turns.length > 0 && !background && (
        <QuoteReveal
          quote={sought}
          transcript={section}
          rowId={soughtRow ? turnsOf(soughtRow)[0].id : null}
          canLoadMore={props.earlierTurns > 0}
          onShowEarlier={showEarlier}
        />
      )}
      <section ref={section} aria-label="Transcript" className="flex min-h-0 flex-1 flex-col">
        <MessageScroller className="min-h-0 flex-1">
          <MessageScrollerViewport
            className={cn(
              "flex scroll-pb-[var(--composer-inset,0px)] pt-4 pb-[calc(1rem+var(--composer-inset,0px))]",
              props.narrow ? "px-3.5" : "px-9 @max-md/chat:px-5",
            )}
          >
            <MessageScrollerContent
              className={cn(threadColumn, "w-full min-w-0", !showsAll && "justify-end")}
            >
              {showsAll && props.above}
              {showsAll && props.earlierTurns > 0 && (
                <div className="text-center">
                  <Button ref={showEarlierWhenSeen} variant="ghost" size="sm" onClick={showEarlier}>
                    Show earlier Turns
                  </Button>
                </div>
              )}
              {(showsAll ? rows : rows.slice(-FIRST_ROWS)).map((row) => {
                const latest = row === rows.at(-1)
                const { id } = turnsOf(row)[0]
                const handoff = turnsOf(row).flatMap((turn) => handoffs.get(turn.id) ?? [])[0]

                return (
                  <RevealsHidden key={id} value={row === soughtRow}>
                    {handoff !== undefined && <ContextHandoffLine {...handoff} />}
                    {"chain" in row ? (
                      <TurnChain
                        lead={props.lead ?? null}
                        turns={row.chain}
                        latest={latest}
                        justSent={row.chain[0] === sentTurn}
                        status={latest ? props.status : null}
                        backgroundTaskCount={latest ? backgroundTaskCount : 0}
                        setup={
                          row.chain.some((turn) => turn.id === props.setup?.turnId)
                            ? (props.setup ?? null)
                            : null
                        }
                      />
                    ) : (
                      <MessageScrollerItem messageId={id} scrollAnchor={false} exactHeight={latest}>
                        {"reply" in row ? (
                          <LeadReply turn={row.reply} lead={row.lead} />
                        ) : "running" in row ? (
                          <div className="border-t pt-3">
                            <BackgroundUpdate turn={row.running} lead={row.lead} />
                          </div>
                        ) : (
                          <BackgroundUpdates lead={row.lead} turns={row.background} />
                        )}
                        <TurnHighlights turnIds={turnsOf(row).map((turn) => turn.id)} />
                      </MessageScrollerItem>
                    )}
                  </RevealsHidden>
                )
              })}
              {sent.steers.map((steer) => (
                <UserMessage
                  key={steer.id}
                  label="Waiting for the agent"
                  message={steer.message}
                  images={steer.images}
                  waiting
                />
              ))}
            </MessageScrollerContent>
            <div className="clear-of-details w-(--details-room) shrink-0" />
          </MessageScrollerViewport>
          {rows.length > 0 && (
            <div className="clear-of-details pointer-events-none absolute inset-y-0 right-(--details-room) left-0 *:data-[active=true]:pointer-events-auto">
              <MessageScrollerButton className="mb-[var(--composer-inset,0px)]" />
            </div>
          )}
          {!props.narrow && (rows.length > 1 || props.earlierTurns > 0) && !background && (
            <TranscriptRail
              rows={rows}
              status={props.status}
              backgroundTaskCount={backgroundTaskCount}
              earlierTurns={props.earlierTurns}
              onShowEarlier={showEarlier}
            />
          )}
        </MessageScroller>
      </section>
    </MessageScrollerProvider>
  )
}

const turnsOf = (row: Row) => {
  if ("chain" in row) return row.chain

  if ("running" in row) return [row.running] as const

  return "reply" in row ? ([row.reply] as const) : row.background
}

function ScrollToSent(props: { sent: Turn | undefined }) {
  const { scrollToEnd } = useMessageScroller()
  const newest = useRef(0)
  const sentAt = props.sent === undefined ? 0 : DateTime.toEpochMillis(props.sent.sentAt)

  useLayoutEffect(() => {
    if (sentAt <= newest.current) return

    newest.current = sentAt
    scrollToEnd()
  }, [sentAt, scrollToEnd])

  return null
}

function TurnMessage(props: { turn: Turn; lead: ThreadWithLead | null }) {
  const { turn } = props

  if (Predicate.isTagged(turn.context, "Update"))
    return props.lead ? (
      <LeadUpdate {...turn.context} />
    ) : (
      <UpdateMessage subscriptions={turn.context.subscriptions} />
    )

  if (Predicate.isTagged(turn.context, "BackgroundWorkEnded")) return null

  if (turn.context?._tag === "AgentReview") return null

  if (Predicate.isTagged(turn.context, "StartedByLead"))
    return <LeadHandoff leadName={turn.context.lead} message={turn.message} images={turn.images} />

  if (isFromAgent(turn.context))
    return (
      <MessageFromAgent
        label={sentFrom(turn.context)}
        message={turn.message}
        images={turn.images}
      />
    )

  return (
    <UserMessage
      message={turn.message}
      images={turn.images}
      feedback={turn.feedback}
      label={sentFrom(turn.context)}
    />
  )
}

const chainsOf = (turns: ReadonlyArray<Turn>) =>
  turns.reduce<Array<Chain>>((chains, turn) => {
    const last = chains.at(-1)

    if (last !== undefined && turn.feedback.length === 0 && startedOnItsOwn(turn))
      chains[chains.length - 1] = [...last, turn]
    else chains.push([turn])

    return chains
  }, [])

const backgroundReplyParts = ({ parts }: Turn) =>
  parts.flatMap((part, end) =>
    Predicate.isTagged(part, "BackgroundReply") ? parts.slice(end - part.partCount, end + 1) : [],
  )

const splitWork = (turns: Chain, isShown: (part: TurnPart) => boolean) => {
  const inBackgroundReply = new Set(turns.flatMap(backgroundReplyParts))

  const isStep = (part: TurnPart) =>
    !inBackgroundReply.has(part) &&
    (Predicate.isTagged(part, "Thinking") ||
      (Predicate.isTagged(part, "ToolCall") && !isShown(part)))

  if (!turns.some(({ parts }) => parts.some(isStep))) return null

  const last = Arr.lastNonEmpty(turns)
  const lastStep = last.parts.findLastIndex(isStep)

  const inReply = (turn: Turn, part: TurnPart, index: number) =>
    isShown(part) ||
    (isRequestPart(part) && isAsync(part)) ||
    inBackgroundReply.has(part) ||
    (turn === last && index > lastStep)

  return {
    work: turns.map((turn) => ({
      turn,
      steps: turn.parts.filter((part, index) => !inReply(turn, part, index)),
    })),
    reply: turns.flatMap((turn) => turn.parts.filter((part, index) => inReply(turn, part, index))),
  }
}

const messageLabel = (turn: Turn) => {
  const line = firstLine(readableText(turn.message))

  if (line !== "") return line

  if (turn.images.length > 0) return "Image"

  return turn.feedback.length > 0 ? "Feedback notes" : "Continued on its own"
}

const turnLabel = (turn: Turn) =>
  turn.context === null
    ? messageLabel(turn)
    : Match.valueTags(turn.context, {
        PullRequest: () => messageLabel(turn),
        Thread: () => messageLabel(turn),
        AgentMessage: () => messageLabel(turn),
        StartedByLead: () => messageLabel(turn),
        DecisionAnswered: (answered) => answeredText(answered, turn.message),
        QuestionAnswered: () => messageLabel(turn),
        Update: ({ subscriptions, cutOff }) =>
          subscriptions.length === 0
            ? cutOff
              ? "Picked up a cut-off Turn"
              : "Update from Glass"
            : `Update from Glass: ${subscriptions.map(subjectText).join(", ")}`,
        AgentReview: () => "Agent review",
        BackgroundWorkEnded: ({ work }) => work.map(backgroundWorkText).join(", "),
      })

const replyOf = (parts: ReadonlyArray<TurnPart>) => {
  const reply = parts
    .findLast((part) => Predicate.isTagged(part, "Text"))
    ?.text.slice(0, 600)
    .trim()

  return reply === undefined || reply === "" ? null : reply
}

const awaitingInput = (turn: Turn) => turn.ended === null && turn.parts.some(holdsTurn)

const railEndingOf = (
  sentAt: DateTime.Utc,
  ended: TurnEnd | null,
  status: string | null,
  tasksInBackground: number,
): Pick<RailTurn, "ending" | "endingKey"> => {
  if (ended === null) return { ending: workingTitle(status), endingKey: `working:${status ?? ""}` }

  return {
    ending: endingOf(sentAt, ended, tasksInBackground).title,
    endingKey: `${DateTime.toEpochMillis(ended.at)}:${tasksInBackground}`,
  }
}

const railTurnsOf = (
  rows: ReadonlyArray<Row>,
  status: string | null,
  backgroundCalls: ReadonlySet<string>,
  backgroundTaskCount: number,
) =>
  rows.map((row, index): RailTurn => {
    if ("reply" in row || "background" in row) {
      const turn = "reply" in row ? row.reply : row.background[0]

      return {
        id: turn.id,
        label: "reply" in row ? row.lead.name : "Background updates",
        reply: replyOf(turn.reply),
        ending: elapsed(turn.sentAt, turn.ended),
        endingKey: `${DateTime.toEpochMillis(turn.sentAt)}:${DateTime.toEpochMillis(turn.ended.at)}`,
      }
    }

    const chain: Chain = "running" in row ? [row.running] : row.chain
    const first = Arr.headNonEmpty(chain)
    const parts = chain.flatMap((turn) => turn.parts)

    const last = Arr.lastNonEmpty(chain)
    const { ended } = last
    const waiting = awaitingInput(last)

    const latest = index === rows.length - 1

    const tasksInBackground =
      latest &&
      toolCallsOf(parts).some((call) => callStatus(call, backgroundCalls) === "background")
        ? backgroundTaskCount
        : 0

    return {
      id: first.id,
      label: turnLabel(first),
      reply: replyOf(parts),
      ...(waiting
        ? { ending: waitingLook.label, endingKey: "waiting" }
        : railEndingOf(first.sentAt, ended, latest ? status : null, tasksInBackground)),
    }
  })

function TranscriptRail(props: {
  rows: ReadonlyArray<Row>
  status: string | null
  backgroundTaskCount: number
  earlierTurns: number
  onShowEarlier: () => void
}) {
  const backgroundCalls = useAtomValue(use(BackgroundToolCalls))

  return (
    <TurnRail
      turns={railTurnsOf(props.rows, props.status, backgroundCalls, props.backgroundTaskCount)}
      earlierTurns={props.earlierTurns}
      onShowEarlier={props.onShowEarlier}
    />
  )
}

const emptyParts: ReadonlyArray<TurnPart> = []

const sameTurns = Arr.makeEquivalence(Equivalence.strictEqual<Turn>())

function ChainedTurn(props: {
  turn: Turn
  parts?: ReadonlyArray<TurnPart>
  last: boolean
  latest: boolean
  working?: string | undefined
}) {
  const { turn } = props

  return (
    <>
      {Predicate.isTagged(turn.context, "BackgroundWorkEnded") && (
        <BackgroundWorkEndedLines work={turn.context.work} />
      )}
      <TurnParts
        parts={props.parts ?? turn.parts}
        streaming={turn.ended === null}
        eagerMarkdown={props.last && props.latest}
        working={props.working}
      />
      {!props.last && turn.ended !== null && !Predicate.isTagged(turn.ended.ending, "Done") && (
        <Trace>
          <TurnEnding ending={endingOf(turn.sentAt, turn.ended, 0)} />
        </Trace>
      )}
    </>
  )
}

const TurnChain = memo(
  function TurnChain(props: {
    turns: Chain
    lead: ThreadWithLead | null
    latest: boolean
    justSent: boolean
    status: string | null
    backgroundTaskCount: number
    setup: SetupRun | null
  }) {
    const { turns, setup } = props
    const settingUp = setup?.ended === null
    const first = Arr.headNonEmpty(turns)
    const last = Arr.lastNonEmpty(turns)
    const parts = turns.flatMap((turn) => turn.parts)

    const tasksInBackground = useAnyToolCallInBackground(
      props.latest && last.ended !== null && Predicate.isTagged(last.ended.ending, "Done")
        ? parts
        : emptyParts,
    )
      ? props.backgroundTaskCount
      : 0

    const ending =
      last.ended === null ? null : endingOf(first.sentAt, last.ended, tasksInBackground)

    const showsProgress =
      useAtomValue(backendReachableAtom, (online) => online || !props.justSent) &&
      !settingUp &&
      !awaitingInput(last)

    const working = showsProgress && ending === null ? workingTitle(props.status) : undefined
    const isShown = useIsShown()

    const worked = ending?.look === "Done" ? splitWork(turns, isShown) : null

    return (
      <MessageScrollerItem
        messageId={first.id}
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
              {setup !== null && <SetupLine run={setup} />}
              {worked === null || last.ended === null ? (
                <>
                  {turns.map((turn) => (
                    <ChainedTurn
                      key={turn.id}
                      turn={turn}
                      last={turn === last}
                      latest={props.latest}
                      working={turn === last ? working : undefined}
                    />
                  ))}
                  {showsProgress && ending !== null && (
                    <Trace>
                      <TurnEnding ending={ending} />
                    </Trace>
                  )}
                </>
              ) : (
                <>
                  <Trace>
                    <TraceCollapsible>
                      <TraceCollapsibleTrigger>
                        <TraceLine>
                          <TraceTitle>Worked for {elapsed(first.sentAt, last.ended)}</TraceTitle>
                        </TraceLine>
                      </TraceCollapsibleTrigger>
                      <TraceCollapsibleContent className="flex flex-col gap-2.5">
                        {worked.work.map(({ turn, steps }) => (
                          <ChainedTurn
                            key={turn.id}
                            turn={turn}
                            parts={steps}
                            last={turn === last}
                            latest={props.latest}
                          />
                        ))}
                      </TraceCollapsibleContent>
                    </TraceCollapsible>
                  </Trace>
                  {worked.reply.length > 0 && (
                    <>
                      <hr className="border-border" />
                      <TurnParts parts={worked.reply} eagerMarkdown={props.latest} />
                    </>
                  )}
                </>
              )}
              {last.ended !== null && <TurnHighlights turnIds={turns.map(({ id }) => id)} />}
            </MessageContent>
          </Message>
        </MessageGroup>
      </MessageScrollerItem>
    )
  },
  (before, after) =>
    before.lead === after.lead &&
    before.latest === after.latest &&
    before.justSent === after.justSent &&
    before.status === after.status &&
    before.backgroundTaskCount === after.backgroundTaskCount &&
    before.setup === after.setup &&
    sameTurns(before.turns, after.turns),
)

type Ending = {
  look: "Replied" | TurnEnd["ending"]["_tag"]
  title: ReactNode
}

const workingTitle = (status: string | null) => `${status ?? "Working"}…`

const endingOf = (sentAt: DateTime.Utc, ended: TurnEnd, tasksInBackground: number): Ending => {
  const duration = elapsed(sentAt, ended)

  if (Predicate.isTagged(ended.ending, "Done") && tasksInBackground > 0)
    return {
      look: "Replied",
      title: (
        <>
          Replied in {duration} · {plural(tasksInBackground, "task")} in the background
        </>
      ),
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

const endingLooks: Record<Ending["look"], { icon: ReactNode; status: "error" | undefined }> = {
  Replied: { icon: <CircleEllipsis />, status: undefined },
  Done: { icon: <CircleCheck />, status: undefined },
  Failed: { icon: <CircleX />, status: "error" },
  Stopped: { icon: <CircleStop />, status: undefined },
  CutOff: { icon: <Unplug />, status: "error" },
  Interrupted: { icon: <CirclePause />, status: undefined },
}

function TurnEnding(props: { ending: Ending }) {
  const { ending } = props
  const { icon, status } = endingLooks[ending.look]

  return ending.look === "Failed" ? (
    <FailedLine>{ending.title}</FailedLine>
  ) : (
    <TraceLine status={status}>
      <TraceIcon>{icon}</TraceIcon>
      <TraceTitle>{ending.title}</TraceTitle>
    </TraceLine>
  )
}
