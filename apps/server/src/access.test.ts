import { assert, it } from "@effect/vitest"
import { RPC_PATH } from "@glass/contracts"
import { Effect } from "effect"
import { LAUNCH_TOKEN, RENDERER_ORIGIN, startBackend } from "../test/harness"

const health = (baseUrl: string, init: { token?: string; origin?: string }) =>
  Effect.promise(() =>
    fetch(`${baseUrl}/health${init.token === undefined ? "" : `?token=${init.token}`}`, {
      headers: init.origin === undefined ? {} : { origin: init.origin },
    }),
  ).pipe(Effect.map((response) => response.status))

it.live("lets in only the launch secret, from the renderer's origin or with no Origin header", () =>
  Effect.gen(function* () {
    const { baseUrl } = yield* startBackend({})

    assert.strictEqual(yield* health(baseUrl, {}), 401)
    assert.strictEqual(yield* health(baseUrl, { token: "wrong" }), 401)
    assert.strictEqual(yield* health(baseUrl, { origin: RENDERER_ORIGIN }), 401)
    assert.strictEqual(yield* health(baseUrl, { token: "wrong", origin: RENDERER_ORIGIN }), 401)

    const rpc = yield* Effect.promise(() => fetch(`${baseUrl}${RPC_PATH}`))

    assert.strictEqual(rpc.status, 401)
    assert.strictEqual(yield* health(baseUrl, { token: LAUNCH_TOKEN }), 204)
    assert.strictEqual(
      yield* health(baseUrl, { token: LAUNCH_TOKEN, origin: "https://evil.example" }),
      403,
    )
    assert.strictEqual(yield* health(baseUrl, { token: LAUNCH_TOKEN, origin: "null" }), 403)
    assert.strictEqual(
      yield* health(baseUrl, { token: LAUNCH_TOKEN, origin: RENDERER_ORIGIN }),
      204,
    )
  }),
)
