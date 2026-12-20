import {
  MessageText,
  PlanEdit,
  Swarm,
  SwarmMember,
  SwarmMessage,
  SwarmPeer,
  type ThreadError,
} from "@glass/contracts"
import { Context, Effect, Predicate, Schema } from "effect"
import { Tool, Toolkit } from "effect/ai"
import { type PeerCaller, SwarmPeers } from "../SwarmPeers"
import { acting, explained, GlassToolFailure, readOnly } from "./glassTools"
import { McpCaller } from "./McpCredentials"
import { forThreads } from "./toolAudience"

const peerAction = acting.pipe(Context.merge(forThreads))

const view = Schema.Struct({
  self: Schema.String,
  swarm: Swarm,
  messages: Schema.Array(SwarmMessage),
})

const saved = Schema.Struct({ saved: Schema.Literal(true) })

export const SwarmTools = Toolkit.make(
  Tool.make("swarm_read", {
    description:
      "Read your Swarm's roster, shared plan with its version, public replies and peer conversation. A null author means the user.",
    success: view,
    failure: GlassToolFailure,
  }).annotateMerge(readOnly.pipe(Context.merge(forThreads))),
  Tool.make("swarm_join", {
    description:
      "Join the Swarm you were invited to and get its current state. Safe to repeat when already joined.",
    success: view,
    failure: GlassToolFailure,
  }).annotateMerge(peerAction),
  Tool.make("swarm_leave", {
    description:
      "Leave this Swarm permanently without stopping anyone else. Post your findings first.",
    success: saved,
    failure: GlassToolFailure,
  }).annotateMerge(peerAction),
  Tool.make("swarm_revise_plan", {
    description:
      "Edit the Markdown summary or specific owners by Thread ID at the last read planVersion. For a handoff include both changes together: clear the old assignment with null and set the new one. Reconcile conflicts via swarm_read.",
    parameters: PlanEdit,
    success: Schema.Struct({ planVersion: Schema.Int }),
    failure: GlassToolFailure,
  }).annotateMerge(peerAction),
  Tool.make("swarm_doing", {
    description: "Update your activity on the roster without starting a Turn. Clear with null.",
    parameters: Schema.Struct({ doing: Schema.NullOr(MessageText) }),
    success: saved,
    failure: GlassToolFailure,
  }).annotateMerge(peerAction),
  Tool.make("swarm_recruit", {
    description:
      "Propose one fresh peer on this worktree. Name a specific purpose. Use null for the default model and effort. The user approves each proposal before it starts.",
    parameters: Schema.Struct({ ...SwarmPeer.fields, purpose: MessageText }),
    success: SwarmMember,
    failure: GlassToolFailure,
  }).annotateMerge(peerAction),
  Tool.make("swarm_send", {
    description:
      "Request action or a reply from one joined peer by Thread ID or use 'everyone' for all other joined peers. Starts or queues a Turn for each. Skip acknowledgement-only replies. Check deliveries for a blocked request. This creates no Subscription.",
    parameters: Schema.Struct({ recipient: Schema.String, text: MessageText }),
    success: SwarmMessage,
    failure: GlassToolFailure,
  }).annotateMerge(peerAction),
  Tool.make("swarm_post", {
    description:
      "Answer the user in the public conversation without starting a Turn. Use swarm_send for peer coordination.",
    parameters: Schema.Struct({ text: MessageText }),
    success: Schema.Struct({ id: Schema.String }),
    failure: GlassToolFailure,
  })
    .annotate(Tool.Strict, true)
    .annotateMerge(peerAction),
)

const call = <A>(run: (caller: PeerCaller) => Effect.Effect<A, ThreadError>) =>
  Effect.gen(function* () {
    const caller = yield* McpCaller.current

    if (!Predicate.isTagged(caller, "Thread") || caller.turnId === null)
      return yield* new GlassToolFailure({
        message: "Only a peer in a running Turn can use Swarm tools.",
      })

    return yield* run({ threadId: caller.threadId, turnId: caller.turnId }).pipe(
      Effect.mapError(explained),
    )
  })

export const SwarmToolHandlers = SwarmTools.toLayer(
  Effect.gen(function* () {
    const peers = yield* SwarmPeers

    return SwarmTools.of({
      swarm_read: () => call(peers.read),
      swarm_join: () => call(peers.join),
      swarm_leave: () => call(peers.leave).pipe(Effect.as({ saved: true as const })),
      swarm_revise_plan: (input) => call((caller) => peers.revise(caller, input)),
      swarm_doing: ({ doing }) =>
        call((caller) => peers.doing(caller, doing)).pipe(Effect.as({ saved: true as const })),
      swarm_recruit: (input) => call((caller) => peers.recruit(caller, input)),
      swarm_post: ({ text }) =>
        call((caller) => peers.post(caller, "public", text)).pipe(Effect.map(({ id }) => ({ id }))),
      swarm_send: ({ recipient, text }) =>
        call((caller) =>
          peers.post(caller, "peers", text, recipient === "everyone" ? null : recipient),
        ),
    })
  }),
)
