import {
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
import { Context, DateTime, Duration, Effect, Match, Option, Result, Schema } from "effect"
import { randomUUID } from "node:crypto"
import { localTime } from "../localTime"
import { cronComesTooSoon, parseCron, SHORTEST_GAP } from "../scheduleTimes"
import { Tool, Toolkit } from "effect/ai"
import { GitHubSource } from "../GitHubSource"
import { Subscriptions } from "../Subscriptions"
import { Transcripts } from "../Transcripts"
import { acting, explained, GlassToolFailure, readOnly } from "./glassTools"
import { McpCaller } from "./McpCredentials"
import { forThreadsAndTheGlobalChat } from "./toolAudience"

const MAX_NOTE_CHARS = 2_000

const SHORTEST_GAP_WORDS = `${Duration.toMinutes(SHORTEST_GAP)} minutes`

const kindList = PullRequestEventKind.literals
  .map((kind) => `${kind}: ${eventKindWords[kind]}`)
  .join(", ")

const Subscribe = Tool.make("subscribe", {
  description: `Subscribes you to a subject, so Glass tells you about the Events that happen to it after your Turn ends. A PR is the only subject you can subscribe to; Glass subscribes you to the work you start by itself, and schedule adds a Subscription to a set time. Use it when the user asks you to look after a PR, such as keeping it green or handling its review feedback, or to be told when a PR you depend on merges. The PR must be open, in a repository the user follows in Glass. Glass replies with what already stands on the PR as Events in standing, or with null there when it hasn't read the PR in detail yet; then its first read sends what stands in an Update. After that, Glass tells what changes. When you are idle, you get one Update with every new Event since the last one, if at least one is of a kind you asked for. Subscribing again to the same subject replaces its kinds and note, and tells only the Events from then on. A Subscription to a PR ends when the PR merges or closes. Glass allows this only in a Turn a message started, not in one with a glass_update block, nor in one that began by itself.`,
  parameters: Schema.Struct({
    subject: PullRequestSubject.annotate({
      description:
        'What to subscribe to, such as {"_tag":"PullRequest","pullRequest":{"owner":"octo-org","repo":"hello-world","number":6}}.',
    }),
    kinds: Schema.optional(
      Schema.Array(PullRequestEventKind)
        .check(Schema.isMinLength(1), Schema.isUnique())
        .annotate({
          description: `The kinds of Event that start an Update. ${kindList}. Defaults to ${defaultSubscriptionKinds.join(", ")}.`,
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

const Schedule = Tool.make("schedule", {
  description: `Adds a Schedule: a Subscription to a set time, so Glass sends you an Update then, giving back your note as what the user asked for, and you do it as you would have for their message. Use it when the user asks you to do something later or as a routine, such as "in 20 minutes, check this again", "look at this PR tomorrow at nine", or "every weekday at nine, go through my open PRs". Give exactly one of at, in, every, or cron. A Schedule set with at or in ends after its Update. One set with every or cron repeats until you or the user end it: it doesn't come due again while its Update waits for you, an every Schedule counts on from when its last Update started, and each Update names it so you can end it with end_subscription once the work is done. To wait on a PR's checks, review feedback, merging, or closing, subscribe to the PR instead: Glass tells you when that happens, so there's no need to look again on a timer. Glass keeps time only while it runs, so a time that passes while Glass is closed or the device sleeps comes due once Glass notices, marked late, except that a repeating Schedule's time Glass notices more than ten minutes late is skipped. Glass allows this only in a Turn a message started, not in one with a glass_update block, nor in one that began by itself.`,
  parameters: Schema.Struct({
    note: Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(MAX_NOTE_CHARS)).annotate({
      description:
        "In your own words, what the user asked you to do then. Glass gives it back to you as their request when the Schedule comes due.",
    }),
    at: Schema.optional(
      LocalDateTime.annotate({
        description:
          "When it comes due, as a local date and time without an offset, such as 2026-11-29T09:00, read in the device's time zone.",
      }),
    ),
    in: Schema.optional(
      Schema.DurationFromString.annotate({
        description: 'How long from now it comes due, such as "20 minutes" or "2 hours".',
      }),
    ),
    every: Schema.optional(
      Schema.DurationFromString.annotate({
        description: `How often it comes due, at least every ${SHORTEST_GAP_WORDS}, such as "30 minutes" or "1 day". It first comes due that long from now.`,
      }),
    ),
    cron: Schema.optional(
      Schema.String.annotate({
        description: `A cron line of five fields (minute, hour, day of month, month, day of week) read in the device's time zone, such as "0 9 * * 1-5" for weekdays at nine. It may not come due less than ${SHORTEST_GAP_WORDS} after its previous time.`,
      }),
    ),
  }),
  success: Schema.Struct({
    subscription: Subscription,
    nextDue: Schema.String.annotate({
      description: "When the Schedule next comes due, in local time with the offset.",
    }),
  }),
  failure: GlassToolFailure,
}).annotateMerge(acting.pipe(Context.merge(forThreadsAndTheGlobalChat)))

const ListedSubscription = Schema.Struct({
  ...Subscription.fields,
  nextDue: Schema.optionalKey(Schema.String).annotate({
    description: "When a Schedule next comes due, in local time with the offset.",
  }),
})

const ListSubscriptions = Tool.make("list_subscriptions", {
  description:
    "Lists your Subscriptions, Schedules among them: what each is about, which kinds of Event start an Update, and the note you left. A Schedule's subject says when or how often it comes due, and nextDue when it next does.",
  success: Schema.Struct({ subscriptions: Schema.Array(ListedSubscription) }),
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
  Schedule,
  ListSubscriptions,
  EndSubscription,
)

const refuse = (message: string) => Effect.fail(new GlassToolFailure({ message }))

interface Given {
  readonly at?: string | undefined
  readonly in?: Duration.Duration | undefined
  readonly every?: Duration.Duration | undefined
  readonly cron?: string | undefined
}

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

  return cronComesTooSoon(parsed.success)
    ? yield* refuse(
        `${line} could come due less than ${SHORTEST_GAP_WORDS} after its previous time; a Schedule may come due at most every ${SHORTEST_GAP_WORDS}.`,
      )
    : CronSchedule.make({ line: line.trim() })
})

const scheduleWhen = Effect.fnUntraced(function* (given: Given) {
  const now = yield* DateTime.now

  if (Object.values(given).filter((value) => value !== undefined).length !== 1)
    return yield* refuse("Give exactly one of at, in, every, or cron.")

  if (given.in !== undefined)
    return Duration.isGreaterThan(given.in, Duration.zero)
      ? OnceSchedule.make({ at: DateTime.addDuration(now, given.in) })
      : yield* refuse("in must be longer than zero.")

  if (given.every !== undefined)
    return Duration.isGreaterThanOrEqualTo(given.every, SHORTEST_GAP)
      ? EverySchedule.make({ interval: given.every })
      : yield* refuse(`every must be at least ${SHORTEST_GAP_WORDS}.`)

  if (given.cron !== undefined) return yield* cronLine(given.cron)

  return yield* onceAt(given.at!, now)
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
      schedule: ({ note, ...given }) =>
        Effect.gen(function* () {
          const { subscriber, askedIn } = yield* calling
          const when = yield* scheduleWhen(given)

          const subscription = yield* subscriptions
            .subscribe(subscriber, askedIn, {
              subject: Effect.succeed(ScheduleSubject.make({ id: randomUUID(), when })),
              kinds: scheduleEventKinds,
              note,
            })
            .pipe(Effect.mapError(explained))

          return { subscription, nextDue: localTime(subscription.nextDue!) }
        }),
      subscribe: ({ subject, kinds, note }) =>
        calling.pipe(
          Effect.flatMap(({ subscriber, askedIn }) =>
            subscriptions
              .subscribe(subscriber, askedIn, {
                subject: gitHub.subject(subject.pullRequest),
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
          Effect.map((listed) => ({
            subscriptions: listed.map(({ nextDue, ...subscription }) =>
              nextDue === undefined
                ? subscription
                : { ...subscription, nextDue: localTime(nextDue) },
            ),
          })),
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
