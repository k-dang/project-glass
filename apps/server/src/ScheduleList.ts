import {
  ListedSchedule,
  type ScheduleSubject,
  type ScheduleWakes,
  type ThreadError,
  WakesGlobalChat,
  WakesThread,
} from "@glass/contracts"
import { Context, DateTime, Effect, Layer, Order, Predicate, Schema, Stream } from "effect"
import { GlobalChat } from "./GlobalChat"
import { Subscriptions, subscriptionOf } from "./Subscriptions"
import { Threads } from "./Threads"

const nextDueOf = ({ when }: ScheduleSubject) => when.at

const byNextDue = Order.mapInput(DateTime.Order, ({ nextDue }: ListedSchedule) => nextDue)

const sameList = Schema.toEquivalence(Schema.Array(ListedSchedule))

export class ScheduleList extends Context.Service<
  ScheduleList,
  { readonly watch: Stream.Stream<ReadonlyArray<ListedSchedule>, ThreadError> }
>()("@glass/server/ScheduleList") {
  static readonly layer = Layer.effect(
    ScheduleList,
    Effect.gen(function* () {
      const subscriptions = yield* Subscriptions
      const threads = yield* Threads
      const globalChat = yield* GlobalChat

      const schedules = subscriptions.changes.pipe(
        Stream.mapEffect(() => subscriptions.about("clock")),
      )

      const watch = Stream.zipLatest(schedules, threads.watch()).pipe(
        Stream.map(([states, current]) => {
          const wakesOf = new Map<string, ScheduleWakes>([
            [globalChat.id, WakesGlobalChat.make({})],
            ...current.map(({ id, name }): [string, ScheduleWakes] => [
              id,
              WakesThread.make({ name }),
            ]),
          ])

          return states
            .flatMap((state) => {
              const wakes = wakesOf.get(state.subscriber)

              return Predicate.isTagged(state.subject, "Schedule") && wakes !== undefined
                ? [
                    new ListedSchedule({
                      subscription: subscriptionOf(state),
                      wakes,
                      nextDue: nextDueOf(state.subject),
                    }),
                  ]
                : []
            })
            .toSorted(byNextDue)
        }),
        Stream.changesWith(sameList),
      )

      return ScheduleList.of({ watch })
    }),
  )
}
