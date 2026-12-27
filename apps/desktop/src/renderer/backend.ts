import { RegistryContext } from "@effect/atom-react"
import { type DesktopBridge, type GlassRpcError, GlassRpcs, TOKEN_PARAM } from "@glass/contracts"
import { Context, Duration, Effect, type Exit, Layer, Stream } from "effect"
import { Atom, AtomRegistry } from "effect/reactivity"
import { RpcClient, type RpcClientError, RpcSerialization } from "effect/rpc"
import { Socket } from "effect/socket"
import { useContext, useMemo } from "react"

declare global {
  interface Window {
    readonly glass: DesktopBridge
  }
}

const backendEndpoint = Effect.promise(() => window.glass.backendEndpoint())

const rpcUrl = backendEndpoint.pipe(
  Effect.map((endpoint) => {
    const url = new URL(endpoint.url)
    url.searchParams.set(TOKEN_PARAM, endpoint.token)

    return url.toString()
  }),
)

export type BackendError = GlassRpcError | RpcClientError.RpcClientError

export const backendConnectedAtom = Atom.make<boolean | undefined>(undefined).pipe(Atom.keepAlive)

export const backendReachableAtom = Atom.map(
  backendConnectedAtom,
  (connected) => connected !== false,
)

export const backendEndpointAtom = Atom.make((get) => {
  get(backendReachableAtom)

  return backendEndpoint
})

const connectionHooks = Layer.effect(
  RpcClient.ConnectionHooks,
  Effect.gen(function* () {
    const registry = yield* AtomRegistry.AtomRegistry

    return {
      onConnect: Effect.sync(() => registry.set(backendConnectedAtom, true)),
      onDisconnect: Effect.sync(() => registry.set(backendConnectedAtom, false)),
    }
  }),
)

const PING_SECONDS = 5

export class Backend extends Context.Service<
  Backend,
  RpcClient.FromGroup<typeof GlassRpcs, RpcClientError.RpcClientError>
>()("@glass/desktop/renderer/Backend") {
  static readonly layer = Layer.effect(Backend, RpcClient.make(GlassRpcs)).pipe(
    Layer.provide(
      RpcClient.layerProtocolSocket({
        retryTransientErrors: true,
        pingInterval: Duration.seconds(PING_SECONDS),
        pingTimeout: Duration.seconds(3 * PING_SECONDS),
      }).pipe(Layer.provide(connectionHooks)),
    ),
    Layer.provide(Socket.layerWebSocket(rpcUrl)),
    Layer.provide(Socket.layerWebSocketConstructorGlobal),
    Layer.provide(RpcSerialization.layerJson),
  )
}

export const backendLayerAtom = Atom.make<Layer.Layer<Backend, never, AtomRegistry.AtomRegistry>>(
  Backend.layer,
).pipe(Atom.keepAlive)

export const backendRuntime = Atom.runtime((get) => get(backendLayerAtom)).pipe(Atom.keepAlive)

export const watchBackend = <A, E>(
  watch: (backend: Backend["Service"], get: Atom.AtomContext) => Stream.Stream<A, E, Backend>,
) =>
  backendRuntime.atom((get) =>
    get(backendReachableAtom)
      ? Stream.unwrap(Backend.useSync((backend) => watch(backend, get)))
      : Stream.never,
  )

export interface BackendRuntime {
  readonly runPromiseExit: <A, E>(
    effect: Effect.Effect<A, E, Backend>,
    options?: Effect.RunOptions,
  ) => Promise<Exit.Exit<A, E>>
}

export const backendRuntimeOf = (registry: AtomRegistry.AtomRegistry): BackendRuntime => ({
  runPromiseExit: (effect, options) =>
    Effect.runPromiseExit(
      AtomRegistry.getResult(registry, backendRuntime).pipe(
        Effect.flatMap((context) => Effect.provideContext(effect, context)),
      ),
      options,
    ),
})

export const useBackendRuntime = () => {
  const registry = useContext(RegistryContext)

  return useMemo(() => backendRuntimeOf(registry), [registry])
}
