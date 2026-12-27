import { ListedSchedule, type ThreadError } from "@glass/contracts"
import { Context, DateTime, Effect, Layer, Order, Schema, Stream } from "effect"
import { nextDue } from "./scheduleTimes"
import { isScheduleState, type ScheduleState, Subscriptions } from "./Subscriptions"
import { Threads } from "./Threads"

const byNextDue = Order.mapInput(DateTime.Order, (listed: ListedSchedule) => listed.nextDue)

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

      const schedules = subscriptions.changes.pipe(
        Stream.mapEffect(() => subscriptions.about("clock")),
      )

      const watch = Stream.zipLatest(schedules, threads.watch()).pipe(
        Stream.map(([states, current]) => {
          const threadsById = new Map(current.map((thread) => [thread.id, thread]))

          const listed = (state: ScheduleState) => {
            const thread = threadsById.get(state.subscriber)

            return thread === undefined
              ? []
              : [
                  new ListedSchedule({
                    id: state.id,
                    thread: { id: thread.id, name: thread.name },
                    schedule: state.subject,
                    note: state.note,
                    nextDue: nextDue(state.subject, state.dueAfter),
                  }),
                ]
          }

          return states.filter(isScheduleState).flatMap(listed).toSorted(byNextDue)
        }),
        Stream.changesWith(sameList),
      )

      return ScheduleList.of({ watch })
    }),
  )
}
