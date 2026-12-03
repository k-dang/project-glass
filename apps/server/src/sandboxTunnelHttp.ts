import { NO_HOST_CONNECTION_STATUS, SANDBOX_TUNNEL_PATH } from "@glass/contracts"
import { Effect, Option } from "effect"
import { HttpRouter } from "effect/http"
import { Sandboxes } from "./Sandboxes"
import { carryTo, refuseTunnel, tunnelPortOf } from "./tunnel"

export const SandboxTunnelRoutes = HttpRouter.add(
  "GET",
  `${SANDBOX_TUNNEL_PATH}/:threadId/:port`,
  (request) =>
    Effect.gen(function* () {
      const { threadId = "", port: asked } = yield* HttpRouter.params
      const port = tunnelPortOf(asked)

      if (port === null) return refuseTunnel(400, "No such port.")

      const host = yield* (yield* Sandboxes).tunnelTo(threadId, port)

      return Option.isNone(host)
        ? refuseTunnel(
            NO_HOST_CONNECTION_STATUS,
            "Glass holds no connection to this Thread's agent host.",
          )
        : yield* carryTo(request, host.value)
    }),
)
