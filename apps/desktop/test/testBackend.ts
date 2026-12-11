import { GlassRpcs } from "@glass/contracts"
import { Context, Effect, Layer, Stream } from "effect"
import { AtomRegistry } from "effect/reactivity"
import { type Rpc, type RpcClient, type RpcClientError, type RpcGroup, RpcTest } from "effect/rpc"
import { expect } from "vite-plus/test"
import { eventually } from "./eventually"
import { closedAfterTest, disposedAfterTest } from "./registry"
import { Backend, backendLayerAtom, backendRuntime } from "../src/renderer/backend"
import { pullRequestRef } from "./workspace"
import {
  FakeGitHub,
  GlassHome,
  type RendererBackendSeed,
  rendererBackend,
} from "../../server/test/desktopTests"

export {
  FakeGitHub,
  GlassHome,
  seedActivity,
  seedAgentReview,
  seedFailedRemoval,
  seedFollowedRepositories,
  seedGlobalChat,
  seedGlobalChatSession,
  seedLeadNotes,
  seedReport,
  seedReviewedRevision,
  seedSandboxRecord,
  seedSavedPlaces,
  seedSettledThreads,
  seedThreadHead,
  seedIssues,
  seedPullRequestJob,
  seedSubscriptions,
  seedThreads,
  seedTour,
  seedTranscript,
  type SeedServices,
  VIEWER,
} from "../../server/test/desktopTests"

export type Handlers = {
  readonly [Current in RpcGroup.Rpcs<typeof GlassRpcs> as Current["_tag"]]: Rpc.ToHandlerFn<
    Current,
    never
  >
}

export type Client = RpcClient.FromGroup<typeof GlassRpcs, RpcClientError.RpcClientError>

export type BackendServices = FakeGitHub | GlassHome

export interface TestBackend extends RendererBackendSeed {
  readonly handlers?: Partial<Handlers>
  readonly setup?: (client: Client) => Effect.Effect<unknown, unknown, BackendServices>
}

const overriding = (handlers: Partial<Handlers>) =>
  Layer.mergeAll(
    Layer.empty,
    ...Object.entries(handlers).map(([tag, handler]) =>
      // SAFETY: Object.entries widens the keys and values of a Partial<Handlers>, whose entries pair each tag with that tag's handler.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      GlassRpcs.toLayerHandler(tag as keyof Handlers, handler as never),
    ),
  )

export const testLayer = ({ handlers = {}, setup, ...seed }: TestBackend = {}) =>
  closedAfterTest(
    Layer.effectContext(
      Effect.gen(function* () {
        if (setup !== undefined) yield* Effect.orDie(setup(yield* RpcTest.makeClient(GlassRpcs)))

        const backend = yield* RpcTest.makeClient(GlassRpcs).pipe(
          Effect.provide(overriding(handlers)),
        )

        return Context.make(Backend, backend).pipe(
          Context.add(FakeGitHub, yield* FakeGitHub),
          Context.add(GlassHome, yield* GlassHome),
        )
      }),
    ).pipe(Layer.provide(rendererBackend(seed))),
  )

export const testRegistry = (backend?: TestBackend) =>
  disposedAfterTest(AtomRegistry.make({ initialValues: [[backendLayerAtom, testLayer(backend)]] }))

export const combined = (...parts: ReadonlyArray<TestBackend>): TestBackend => {
  const agentRunners = parts.findLast((part) => part.agentRunners !== undefined)?.agentRunners

  return {
    seed: Effect.forEach(parts, (part) => part.seed ?? Effect.void, { discard: true }),
    setup: (client) =>
      Effect.forEach(parts, (part) => part.setup?.(client) ?? Effect.void, { discard: true }),
    handlers: Object.assign({}, ...parts.map((part) => part.handlers)),
    git: parts.some((part) => part.git === true),
    ...(agentRunners !== undefined && { agentRunners }),
  }
}

export const run = <A>(effect: Effect.Effect<A, unknown>) => Effect.runPromise(Effect.orDie(effect))

export const started = (registry: AtomRegistry.AtomRegistry) =>
  Effect.runPromise(AtomRegistry.getResult(registry, backendRuntime))

export const callBackend = <A, E>(
  registry: AtomRegistry.AtomRegistry,
  use: (client: Client) => Effect.Effect<A, E, BackendServices>,
) =>
  Effect.runPromise(
    AtomRegistry.getResult(registry, backendRuntime).pipe(
      Effect.flatMap((context) =>
        use(Context.get(context, Backend)).pipe(
          Effect.provideService(FakeGitHub, Context.getUnsafe(context, FakeGitHub)),
          Effect.provideService(GlassHome, Context.getUnsafe(context, GlassHome)),
        ),
      ),
    ),
  )

export const fakePullRequest = (
  reference: {
    readonly owner: string
    readonly repo: string
    readonly number: number
  } = pullRequestRef,
) => Effect.map(FakeGitHub, (github) => github.pullRequest(reference))

export const loadWorkspace = (registry: AtomRegistry.AtomRegistry) =>
  callBackend(registry, (backend) => backend.LoadPullRequest({ pullRequest: pullRequestRef }))

export interface Parked<P, A, E = never> {
  readonly payload: P
  readonly answer: (result: Effect.Effect<A, E>) => void
}

export interface Held<P, A, E> extends Parked<P, A, E> {
  readonly proceed: () => void
}

type Reply<Tag extends keyof Handlers> = ReturnType<Handlers[Tag]>

export type HeldCall<Tag extends keyof Handlers> = Held<
  Parameters<Handlers[Tag]>[0],
  Effect.Success<Reply<Tag>>,
  Effect.Error<Reply<Tag>>
>

type Options = { readonly rpc: Rpc.Any }

type RealHandler<P, R> = (payload: P, options: Options) => R

/* oxlint-disable typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions, typescript/no-unnecessary-type-parameters -- SAFETY: An override runs in the server's context, which holds every real handler, and each caller only wraps a tag whose real handler takes P and replies with R. */
const realHandler = <P, R>(options: Options) =>
  GlassRpcs.accessHandler(options.rpc._tag as keyof Handlers) as unknown as Effect.Effect<
    RealHandler<P, R>
  >

export const passThrough = <P, A, E>(payload: P, options: Options) =>
  Effect.flatMap(realHandler<P, Effect.Effect<A, E>>(options), (handle) => handle(payload, options))

export const passThroughStream = <P, A, E>(payload: P, options: Options) =>
  Stream.unwrap(
    Effect.map(realHandler<P, Stream.Stream<A, E>>(options), (handle) => handle(payload, options)),
  )
/* oxlint-enable typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions, typescript/no-unnecessary-type-parameters */

export const recording =
  <P, A, E>(payloads: Array<P>) =>
  (payload: P, options: Options) => {
    payloads.push(payload)

    return passThrough<P, A, E>(payload, options)
  }

export const recordingStream =
  <P, A, E>(payloads: Array<P>) =>
  (payload: P, options: Options) => {
    payloads.push(payload)

    return passThroughStream<P, A, E>(payload, options)
  }

export const hold =
  <P, A, E>(queue: Array<Held<P, A, E>>) =>
  (payload: P, options: Options) =>
    Effect.callback<A, E>((resume) => {
      queue.push({
        payload,
        answer: resume,
        proceed: () => resume(passThrough(payload, options)),
      })
    })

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
