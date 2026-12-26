import {
  ChecksWaitSubject,
  defaultSubscriptionKinds,
  Event,
  eventKindWords,
  CronSchedule,
  EverySchedule,
  OnceSchedule,
  PullRequestEventKind,
  PullRequestSubject,
  scheduleEventKinds,
  ScheduleSubject,
  Subscription,
} from "@glass/contracts"
import { Context, Cron, DateTime, Duration, Effect, Match, Option, Result, Schema } from "effect"
import { randomUUID } from "node:crypto"
import { localTime } from "../localTime"
import { cronComesTooSoon, parseCron, SHORTEST_GAP, SKIPPED_AFTER } from "../scheduleTimes"
import { Tool, Toolkit } from "effect/ai"
import { GitHubSource } from "../GitHubSource"
import { Subscriptions } from "../Subscriptions"
import { Transcripts } from "../Transcripts"
import { acting, explained, GlassToolFailure, readOnly } from "./glassTools"
import { McpCaller } from "./McpCredentials"
import { forThreadsAndTheGlobalChat } from "./toolAudience"

const MAX_NOTE_CHARS = 2_000

const SHORTEST_GAP_WORDS = `${Duration.toMinutes(SHORTEST_GAP)} minutes`

const SKIPPED_AFTER_WORDS = `${Duration.toMinutes(SKIPPED_AFTER)} minutes`

const kindList = PullRequestEventKind.literals
  .map((kind) => `${kind}: ${eventKindWords[kind]}`)
  .join(", ")

const Subscribe = Tool.make("subscribe", {
  description: `Subscribes you to a subject, so Glass tells you about the Events that happen to it after your Turn ends. A PR is the only subject you can subscribe to; Glass subscribes you to the work you start by itself, and schedule adds a Subscription to a set time. Use it when the user asks you to look after one, such as keeping it green or handling its review feedback, or to be told when a PR you depend on merges. Don't subscribe unasked, not even to a PR you open. The PR must be open, in a repository the user follows in Glass or a Thread works in. Glass replies with what already stands on the PR as Events in standing, or with null there when it hasn't read the PR in detail yet; then its first read sends what stands in an Update. After that, Glass tells what changes. When you are idle, you get one Update with the new Events of the kinds you asked for since the last one. Subscribing again to the same subject replaces its kinds and note, and tells only the Events from then on. A Subscription to a PR ends when the PR merges or closes. Glass allows this only in a Turn a message started, not in one with a glass_update block, nor in one that began by itself.`,
  parameters: Schema.Struct({
    subject: PullRequestSubject.annotate({
      description:
        'What to subscribe to, such as {"_tag":"PullRequest","pullRequest":{"owner":"octo-org","repo":"hello-world","number":6}}.',
    }),
    kinds: Schema.optional(
      Schema.Array(PullRequestEventKind)
        .check(Schema.isMinLength(1), Schema.isUnique())
        .annotate({
          description: `The kinds of Event that start an Update. ${kindList}. A UserComment is a comment or review the user writes on GitHub. Defaults to ${defaultSubscriptionKinds.join(", ")}.`,
        }),
    ),
    note: Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(MAX_NOTE_CHARS)).annotate({
      description:
        "In your own words, what the user asked you to do about it. Glass gives it back to you with what happened.",
    }),
  }),
  success: Schema.Struct({
    subscription: Subscription,
    standing: Schema.NullOr(Schema.Array(Event)),
  }),
  failure: GlassToolFailure,
}).annotateMerge(acting.pipe(Context.merge(forThreadsAndTheGlobalChat)))

const LocalDateTime = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/),
)

const ScheduleTimeInput = Schema.Union([
  Schema.Struct({
    at: LocalDateTime.annotate({
      description:
        "When it comes due, as a local date and time without an offset, such as 2026-11-29T09:00, read in the device's time zone.",
    }),
  }),
  Schema.Struct({
    in: Schema.DurationFromString.annotate({
      description: 'How long from now it comes due, such as "20 minutes" or "2 hours".',
    }),
  }),
  Schema.Struct({
    every: Schema.DurationFromString.annotate({
      description: `How often it comes due, at least every ${SHORTEST_GAP_WORDS}, such as "30 minutes" or "1 day". It first comes due that long from now.`,
    }),
  }),
  Schema.Struct({
    cron: Schema.String.annotate({
      description: `A cron line of five fields (minute, hour, day of month, month, day of week) read in the device's time zone, such as "0 9 * * 1-5" for weekdays at nine. It may not come due less than ${SHORTEST_GAP_WORDS} after its previous time.`,
    }),
  }),
]).annotate({
  description:
    'When it comes due: an object with exactly one of at, in, every, or cron, such as {"in": "20 minutes"}.',
})

const AgentSubscription = Schema.Struct({
  ...Subscription.fields,
  nextDue: Schema.optionalKey(Schema.String).annotate({
    description: "When a Schedule next comes due, in local time with the offset.",
  }),
})

const forAgent = ({ nextDue, ...subscription }: Subscription) =>
  nextDue === undefined ? subscription : { ...subscription, nextDue: localTime(nextDue) }

const Schedule = Tool.make("schedule", {
  description: `Adds a Schedule: a Subscription to a set time, so Glass sends you an Update then, giving back your note as what the user asked for, and you do it as you would have for their message. Use it when the user asks you to do something later or as a routine, such as "in 20 minutes, check this again", "look at this PR tomorrow at nine", or "every weekday at nine, go through my open PRs". Say when with exactly one of at, in, every, or cron. A Schedule set with at or in ends after its Update. One set with every or cron repeats until you or the user end it: it doesn't come due again while its Update waits for you, an every Schedule counts on from when its last Update started, and each Update names it so you can end it with end_subscription once the work is done. To hear when a PR's checks fail, or when it gets review feedback, merges, or closes, subscribe to the PR instead: Glass tells you when that happens, so there's no need to keep looking. Glass keeps time only while it runs, so a time that passes while Glass is closed or the device sleeps comes due once Glass notices, marked late, except that a repeating Schedule's time Glass notices more than ${SKIPPED_AFTER_WORDS} late is skipped. Glass allows this only in a Turn a message started, not in one with a glass_update block, nor in one that began by itself.`,
  parameters: Schema.Struct({
    note: Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(MAX_NOTE_CHARS)).annotate({
      description:
        "In your own words, what the user asked you to do then. Glass gives it back to you as their request when the Schedule comes due.",
    }),
    when: ScheduleTimeInput,
  }),
  success: Schema.Struct({ subscription: AgentSubscription }),
  failure: GlassToolFailure,
})
  .annotate(Tool.Strict, true)
  .annotateMerge(acting.pipe(Context.merge(forThreadsAndTheGlobalChat)))

const WaitForChecks = Tool.make("wait_for_checks", {
  description:
    "When the user asks, wait once for checks on an open PR at an exact commit. Give the full head SHA and a UTC deadline with Z. Finish your Turn after registering. Unless the Thread settles or the wait is canceled, Glass sends one Update when checks pass or fail, the head changes, the PR merges or closes, or the deadline passes. Only a Turn started by a message can add a wait. Cancel with end_subscription.",
  parameters: Schema.Struct({
    pullRequest: ChecksWaitSubject.fields.pullRequest,
    head: ChecksWaitSubject.fields.head,
    deadline: Schema.String.check(
      Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/),
    ),
    note: Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(MAX_NOTE_CHARS)),
  }),
  success: Schema.Struct({ subscription: AgentSubscription }),
  failure: GlassToolFailure,
}).annotateMerge(acting.pipe(Context.merge(forThreadsAndTheGlobalChat)))

const ListSubscriptions = Tool.make("list_subscriptions", {
  description:
    "Lists your Subscriptions, Schedules among them: what each is about, which kinds of Event start an Update, and its note. A Schedule's subject says when or how often it comes due, and nextDue when it next does.",
  success: Schema.Struct({ subscriptions: Schema.Array(AgentSubscription) }),
  failure: GlassToolFailure,
}).annotateMerge(readOnly.pipe(Context.merge(forThreadsAndTheGlobalChat)))

const EndSubscription = Tool.make("end_subscription", {
  description:
    "Ends one of your Subscriptions, so Glass stops telling you about that subject, or ends a Schedule before it comes due. Use it when the user asks you to stop looking after it, or to cancel a Schedule.",
  parameters: Schema.Struct({
    subscriptionId: Schema.String.annotate({
      description: "The Subscription's id, from list_subscriptions.",
    }),
  }),
  success: Schema.Struct({ ended: Schema.Literal(true) }),
  failure: GlassToolFailure,
}).annotateMerge(acting.pipe(Context.merge(forThreadsAndTheGlobalChat)))

export const SubscriptionTools = Toolkit.make(
  Subscribe,
  WaitForChecks,
  Schedule,
  ListSubscriptions,
  EndSubscription,
)

const refuse = (message: string) => Effect.fail(new GlassToolFailure({ message }))

const onceAt = Effect.fnUntraced(function* (at: string, now: DateTime.Utc) {
  const zoned = DateTime.makeZoned(at, {
    timeZone: DateTime.zoneMakeLocal(),
    adjustForTimeZone: true,
  })

  if (Option.isNone(zoned)) return yield* refuse(`${at} isn't a date and time.`)

  const due = DateTime.toUtc(zoned.value)

  return DateTime.isGreaterThan(due, now)
    ? OnceSchedule.make({ at: due })
    : yield* refuse(
        `${localTime(due)} has passed; it is ${localTime(now)} now. Check the date the user meant.`,
      )
})

const cronLine = Effect.fnUntraced(function* (line: string) {
  if (line.trim().split(/\s+/).length !== 5)
    return yield* refuse(`${line} isn't a cron line of five fields.`)

  const parsed = parseCron(line)

  if (Result.isFailure(parsed))
    return yield* refuse(`${line} isn't a cron line: ${parsed.failure.message}`)

  if (cronComesTooSoon(parsed.success))
    return yield* refuse(
      `${line} could come due less than ${SHORTEST_GAP_WORDS} after its previous time; a Schedule may come due at most every ${SHORTEST_GAP_WORDS}.`,
    )

  return Result.isFailure(Result.try(() => Cron.next(parsed.success)))
    ? yield* refuse(`${line} never comes due.`)
    : CronSchedule.make({ line: line.trim() })
})

const scheduleWhen = Effect.fnUntraced(function* (when: typeof ScheduleTimeInput.Type) {
  const now = yield* DateTime.now

  const length = "in" in when ? when.in : "every" in when ? when.every : Duration.zero

  if (Option.isNone(DateTime.make(DateTime.toEpochMillis(now) + Duration.toMillis(length))))
    return yield* refuse("That length of time is too long for a Schedule.")

  if ("in" in when)
    return Duration.isGreaterThan(when.in, Duration.zero)
      ? OnceSchedule.make({ at: DateTime.addDuration(now, when.in) })
      : yield* refuse("in must be longer than zero.")

  if ("every" in when)
    return Duration.isGreaterThanOrEqualTo(when.every, SHORTEST_GAP)
      ? EverySchedule.make({ interval: when.every })
      : yield* refuse(`every must be at least ${SHORTEST_GAP_WORDS}.`)

  if ("cron" in when) return yield* cronLine(when.cron)

  return yield* onceAt(when.at, now)
})

export const SubscriptionToolHandlers = SubscriptionTools.toLayer(
  Effect.gen(function* () {
    const subscriptions = yield* Subscriptions
    const gitHub = yield* GitHubSource
    const transcripts = yield* Transcripts

    const calling = McpCaller.current.pipe(
      Effect.flatMap((caller) =>
        Match.value(caller).pipe(
          Match.tagsExhaustive({
            Thread: ({ threadId, turnId }) =>
              Effect.succeed({ subscriber: threadId, askedIn: { threadId, turnId } }),
            GlobalChat: ({ globalChatId, sessionId }) =>
              transcripts.runningTurn(sessionId).pipe(
                Effect.mapError(explained),
                Effect.map((turnId) => ({
                  subscriber: globalChatId,
                  askedIn: { threadId: sessionId, turnId },
                })),
              ),
            OutsideAgent: () =>
              Effect.fail(
                new GlassToolFailure({
                  message: "Only a Thread's agent and the Global chat have Subscriptions.",
                }),
              ),
          }),
        ),
      ),
    )

    return SubscriptionTools.of({
      schedule: ({ note, when: given }) =>
        Effect.gen(function* () {
          const { subscriber, askedIn } = yield* calling
          const when = yield* scheduleWhen(given)

          const subscription = yield* subscriptions
            .subscribe(subscriber, askedIn, {
              prepare: Effect.succeed({
                subject: ScheduleSubject.make({ id: randomUUID(), when }),
              }),
              kinds: scheduleEventKinds,
              note,
            })
            .pipe(Effect.mapError(explained))

          return { subscription: forAgent(subscription) }
        }),
      wait_for_checks: ({ pullRequest, head, deadline, note }) =>
        Effect.gen(function* () {
          const { subscriber, askedIn } = yield* calling
          const at = DateTime.make(deadline)

          if (Option.isNone(at) || DateTime.isLessThanOrEqualTo(at.value, yield* DateTime.now))
            return yield* refuse("Give a future UTC deadline, such as 2026-12-31T15:00:00Z.")

          const subscription = yield* subscriptions
            .subscribe(subscriber, askedIn, {
              prepare: gitHub.prepare(pullRequest, {
                head: head.toLowerCase(),
                deadline: at.value,
              }),
              kinds: ["ChecksWaitEnded"],
              note,
            })
            .pipe(Effect.mapError(explained))

          return { subscription: forAgent(subscription) }
        }),
      subscribe: ({ subject, kinds, note }) =>
        calling.pipe(
          Effect.flatMap(({ subscriber, askedIn }) =>
            subscriptions
              .subscribe(subscriber, askedIn, {
                prepare: gitHub.prepare(subject.pullRequest),
                kinds: kinds ?? defaultSubscriptionKinds,
                note,
              })
              .pipe(Effect.mapError(explained)),
          ),
          Effect.flatMap((subscription) =>
            gitHub
              .standing(subject.pullRequest)
              .pipe(Effect.map((standing) => ({ subscription, standing }))),
          ),
        ),
      list_subscriptions: () =>
        calling.pipe(
          Effect.flatMap(({ subscriber }) =>
            subscriptions.list(subscriber).pipe(Effect.mapError(explained)),
          ),
          Effect.map((listed) => ({ subscriptions: listed.map(forAgent) })),
        ),
      end_subscription: ({ subscriptionId }) =>
        Effect.gen(function* () {
          const { subscriber } = yield* calling

          const ended = yield* subscriptions
            .end(subscriber, subscriptionId)
            .pipe(Effect.mapError(explained))

          if (!ended)
            return yield* new GlassToolFailure({
              message:
                "You have no Subscription with that id. list_subscriptions names the ones you have.",
            })

          return { ended: true as const }
        }),
    })
  }),
)
