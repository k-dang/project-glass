import {
  GlobalChatSubscriber,
  ListedSchedule,
  type ScheduleSubscriber,
  type ThreadError,
  ThreadSubscriber,
} from "@glass/contracts"
import { Context, DateTime, Effect, Layer, Order, Schema, Stream } from "effect"
import { GlobalChat } from "./GlobalChat"
import { Subscriptions, subscriptionOf } from "./Subscriptions"
import { Threads } from "./Threads"

const byNextDue = Order.mapInput(
  DateTime.Order,
  ({ nextDue }: { readonly nextDue: DateTime.Utc }) => nextDue,
)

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
          const subscriberOf = new Map<string, ScheduleSubscriber>([
            [globalChat.id, GlobalChatSubscriber.make({})],
            ...current.map(({ id, name }): [string, ScheduleSubscriber] => [
              id,
              ThreadSubscriber.make({ name }),
            ]),
          ])

          return states
            .flatMap((state) => {
              const subscriber = subscriberOf.get(state.subscriber)
              const subscription = subscriptionOf(state)
              const { nextDue } = subscription

              return nextDue !== undefined && subscriber !== undefined
                ? [{ listed: new ListedSchedule({ subscription, subscriber }), nextDue }]
                : []
            })
            .toSorted(byNextDue)
            .map(({ listed }) => listed)
        }),
        Stream.changesWith(sameList),
      )

      return ScheduleList.of({ watch })
    }),
  )
}
