import type { GlassRpcs } from "@glass/contracts"
import { Effect, Layer } from "effect"
import { AtomRegistry } from "effect/reactivity"
import type { Rpc, RpcGroup } from "effect/rpc"
import { expect } from "vite-plus/test"
import { Backend, backendLayerAtom } from "../src/renderer/backend"
import { eventually } from "./eventually"
import { disposedAfterTest } from "./registry"

export type Handlers = {
  readonly [Current in RpcGroup.Rpcs<typeof GlassRpcs> as Current["_tag"]]: Rpc.ToHandlerFn<
    Current,
    never
  >
}

type Reply<Tag extends keyof Handlers> = ReturnType<Handlers[Tag]>

export interface Parked<P, A, E = never> {
  readonly payload: P
  readonly answer: (result: Effect.Effect<A, E>) => void
}

export type ParkedCall<Tag extends keyof Handlers> = Parked<
  Parameters<Handlers[Tag]>[0],
  Effect.Success<Reply<Tag>>,
  Effect.Error<Reply<Tag>>
>

export const park =
  <P, A, E = never>(queue: Array<Parked<P, A, E>>) =>
  (payload: P) =>
    Effect.callback<A, E>((resume) => {
      queue.push({ payload, answer: resume })
    })

export const next = async <T>(queue: Array<T>) => {
  await eventually(() => expect(queue).not.toHaveLength(0))

  return queue.shift()!
}

export const storeRegistry = (handlers: Partial<Handlers>) =>
  disposedAfterTest(
    AtomRegistry.make({
      initialValues: [
        // SAFETY: A handler takes the payload its client method takes and replies the same way; the client's options and extra RpcClientError go unused.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions
        [backendLayerAtom, Layer.mock(Backend, handlers as unknown as Partial<Backend["Service"]>)],
      ],
    }),
  )
