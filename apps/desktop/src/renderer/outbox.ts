import { isNothingUnsent, ThreadError, type ThreadMessageInput } from "@glass/contracts"
import { Cause, Effect, Exit, Option, Predicate } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import {
  feedbackNotesAtom,
  transcriptAtom,
  unsentMessageAtom,
  writtenFeedbackAtom,
} from "./threadsArea"
import { Backend, backendConnectedAtom, backendRuntimeOf, backendRuntime } from "./backend"
import { writtenAtom } from "./composer"
import { problemOf, type Problem } from "./problems"
import { showSent } from "./sentMessages"
import { changeReply, openReplies, replies, type Reply } from "./replyStore"

export const pendingReply = Atom.family((_id: string) =>
  Atom.make<Reply | null>(null).pipe(Atom.keepAlive),
)

export const replyProblem = Atom.family((_id: string) =>
  Atom.make<Problem | null>(null).pipe(Atom.keepAlive),
)

export const refusedReplies = Atom.family((_id: string) =>
  Atom.make<ReadonlyArray<Reply>>([]).pipe(Atom.keepAlive),
)

export const outboxProblem = Atom.make(false).pipe(Atom.keepAlive)

const storageError = () =>
  new ThreadError({
    message:
      "Glass couldn't save your message on this device. Check your available space and try again.",
  })

export const outbox = Atom.make((get) => {
  const registry = get.registry
  const db = openReplies()
  const pending = new Map<string, Reply>()
  const active = new Map<string, AbortController>()
  const waiting = new Map<string, ReturnType<typeof setTimeout>>()
  const shown = new Map<string, ReturnType<typeof showSent>>()
  let closed = false

  const notesOf = ({ threadId, feedback }: Reply["input"]) => {
    if (feedback.length === 0) return []

    const notes =
      registry.get(writtenFeedbackAtom(threadId)) ??
      Option.getOrElse(AsyncResult.value(registry.get(feedbackNotesAtom(threadId))), () => [])

    return notes.filter(({ id }) => feedback.includes(id))
  }

  const show = ({ input }: Reply) => {
    const { threadId, messageId, message, images } = input

    shown.set(
      messageId,
      showSent(
        registry,
        { composerKey: threadId, transcript: transcriptAtom(threadId) },
        { id: messageId, message, images, feedback: notesOf(input) },
      ),
    )
  }

  const hide = ({ messageId }: Reply["input"]) => {
    shown.get(messageId)?.drop()
    shown.delete(messageId)
  }

  const failed = () => {
    if (!closed) registry.set(outboxProblem, true)
  }

  const forget = async ({ threadId, messageId, feedback }: Reply["input"]) => {
    pending.delete(threadId)
    shown.delete(messageId)
    await changeReply(db, (store) => store.delete(threadId))

    if (closed) return

    if (feedback.length) {
      registry.update(writtenFeedbackAtom(threadId), (notes) =>
        notes === null ? null : notes.filter(({ id }) => !feedback.includes(id)),
      )
      registry.refresh(feedbackNotesAtom(threadId))
    }

    registry.set(pendingReply(threadId), null)
  }

  const restore = async ({ input }: Reply) => {
    const { threadId, message, images } = input
    const composed = { message, images }
    registry.set(writtenAtom(threadId), composed)

    const saved = await backendRuntimeOf(registry).runPromiseExit(
      Backend.use((backend) => backend.SaveUnsentMessage({ threadId, ...composed })),
    )

    if (Exit.isFailure(saved)) return
    await changeReply(db, (store) => store.delete("refused:" + input.messageId))

    if (closed) return
    registry.update(refusedReplies(threadId), (all) =>
      all.filter((r) => r.input.messageId !== input.messageId),
    )
  }

  const deliver = async (reply: Reply, delay = 1000): Promise<void> => {
    const { input } = reply
    const { threadId } = input

    if (
      closed ||
      pending.get(threadId) !== reply ||
      active.has(threadId) ||
      waiting.has(threadId) ||
      reply.refused ||
      registry.get(backendConnectedAtom) === false
    )
      return
    const controller = new AbortController()
    active.set(threadId, controller)

    const exit = await backendRuntimeOf(registry).runPromiseExit(
      Backend.use((backend) => backend.SendMessage(input)),
      { signal: controller.signal },
    )

    if (active.get(threadId) !== controller) return
    active.delete(threadId)

    if (Exit.isSuccess(exit)) {
      registry.refresh(unsentMessageAtom(threadId))

      await forget(input)

      return
    }

    const error = Option.getOrUndefined(Cause.findErrorOption(exit.cause))

    if (error === undefined || Predicate.isTagged(error, "RpcClientError")) {
      waiting.set(
        threadId,
        setTimeout(() => {
          waiting.delete(threadId)
          void deliver(reply, Math.min(delay * 2, 30000)).catch(failed)
        }, delay),
      )

      return
    }

    const refused = problemOf(exit.cause)
    const saved = { input, refused }
    pending.delete(threadId)
    await changeReply(db, (store) => {
      store.delete(threadId)
      store.add(saved, "refused:" + input.messageId)
    })

    if (closed) return

    if (input.feedback.length) {
      registry.set(writtenFeedbackAtom(threadId), null)
      registry.refresh(feedbackNotesAtom(threadId))
    }

    hide(input)
    registry.set(pendingReply(threadId), null)
    registry.set(replyProblem(threadId), refused)
    const written = registry.get(writtenAtom(threadId))

    registry.update(refusedReplies(threadId), (all) => [...all, saved])

    if (written !== null && isNothingUnsent(written)) await restore(saved)
  }

  const loaded = replies(db).then((rows) => {
    if (closed) return

    for (const reply of rows) {
      const { threadId } = reply.input

      if (reply.refused) {
        registry.update(refusedReplies(threadId), (all) => [...all, reply])
        registry.set(replyProblem(threadId), reply.refused)
      } else {
        pending.set(threadId, reply)
        show(reply)
        registry.set(pendingReply(threadId), reply)
        void deliver(reply).catch(failed)
      }
    }
  })

  void loaded.catch(failed)

  const pause = () => {
    for (const controller of active.values()) controller.abort()
    active.clear()

    for (const timer of waiting.values()) clearTimeout(timer)
    waiting.clear()
  }

  const stop = registry.subscribe(backendConnectedAtom, (connected) => {
    if (!connected) pause()
    else for (const row of pending.values()) void deliver(row).catch(failed)
  })

  get.addFinalizer(() => {
    closed = true
    stop()
    pause()
    void db.then((connection) => connection.close()).catch(() => {})
  })

  return {
    submit: (threadId: string, sent: ThreadMessageInput) =>
      Effect.tryPromise({
        try: async () => {
          await loaded
          const reply = { input: { threadId, messageId: crypto.randomUUID(), ...sent } }
          const outstanding = registry.get(pendingReply(threadId))
          show(reply)
          registry.set(replyProblem(threadId), null)
          registry.set(pendingReply(threadId), reply)

          try {
            await changeReply(db, (store) => store.add(reply, threadId))
          } catch (error) {
            hide(reply.input)
            registry.set(pendingReply(threadId), outstanding)
            throw error
          }

          if (closed) return
          pending.set(threadId, reply)
          void deliver(reply).catch(failed)
        },
        catch: storageError,
      }),
    restore: (reply: Reply) => restore(reply).catch(failed),
  }
}).pipe(Atom.keepAlive)

export const sendMessageAtom = Atom.family((threadId: string) =>
  backendRuntime.fn((sent: ThreadMessageInput, get) =>
    get.registry.get(outbox).submit(threadId, sent),
  ),
)
