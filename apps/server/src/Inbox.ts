import { type InboxItem, InboxItems } from "@glass/contracts"
import { Array as Arr, Context, DateTime, Effect, Layer, Order, Schema, Stream } from "effect"
import { AgentInputs } from "./AgentInputs"
import { CheckIns } from "./CheckIns"
import { McpOAuth } from "./mcp/McpOAuth"

const isBlocking = (item: InboxItem) => "blocking" in item && item.blocking

const blockingFirst = Order.combine(
  Order.mapInput(Order.Boolean, (item: InboxItem) => !isBlocking(item)),
  Order.mapInput(DateTime.Order, (item: InboxItem) => item.since),
)

export class Inbox extends Context.Service<
  Inbox,
  {
    readonly watch: () => Stream.Stream<InboxItems>
  }
>()("@glass/server/Inbox") {
  static readonly layer = Layer.effect(
    Inbox,
    Effect.gen(function* () {
      const inputs = yield* AgentInputs
      const checkIns = yield* CheckIns
      const oauth = yield* McpOAuth

      return Inbox.of({
        watch: () =>
          Stream.zipLatestAll(inputs.watch(), checkIns.watch(), oauth.watchRequests()).pipe(
            Stream.map((waiting): InboxItems => Arr.sort(waiting.flat(), blockingFirst)),
            Stream.changesWith(Schema.toEquivalence(InboxItems)),
          ),
      })
    }),
  )
}
