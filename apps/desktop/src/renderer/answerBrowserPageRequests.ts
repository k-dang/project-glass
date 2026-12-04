import { type BrowserPageAnswer, BrowserPageReady, BrowserPageRefused } from "@glass/contracts"
import { browserPartitionOf } from "@glass/contracts/desktop"
import { Stream } from "effect"
import { Atom, AsyncResult, type AtomRegistry } from "effect/reactivity"
import { Backend, backendRuntime, backendRuntimeOf } from "./backend"
import {
  agentHeldThreads,
  agentPageOf,
  askBrowserPage,
  liveBrowserPage,
  releaseBrowserPage,
} from "./browserPages"
import { workingThreadsAtom } from "./threadsArea"

const browserPageRequestsAtom = backendRuntime
  .atom(Stream.unwrap(Backend.useSync((backend) => backend.WatchBrowserPageRequests())))
  .pipe(Atom.keepAlive)

export const browserControlAtom = backendRuntime
  .atom(Stream.unwrap(Backend.useSync((backend) => backend.WatchBrowserControl())))
  .pipe(Atom.keepAlive)

export const answerBrowserPageRequests = (registry: AtomRegistry.AtomRegistry) => {
  const runtime = backendRuntimeOf(registry)
  const answering = new Set<string>()

  const reply = (id: string, answer: BrowserPageAnswer) =>
    void runtime.runPromiseExit(
      Backend.use((backend) => backend.AnswerBrowserPageRequest({ id, answer })),
    )

  const takeOver = (webContentsId: number) => {
    const threadId = agentPageOf(webContentsId)

    if (threadId === null) return

    const controls = AsyncResult.getOrElse(registry.get(browserControlAtom), () => [])

    if (controls.some((control) => control.threadId === threadId && control.userTookOver)) return

    const view = liveBrowserPage(threadId)

    if (view?.isWaitingForResponse() === true) view.stop()

    void runtime.runPromiseExit(Backend.use((backend) => backend.TakeOverBrowser({ threadId })))
  }

  let hearing = false

  const relayOf = (view: HTMLWebViewElement) => {
    if (!hearing) {
      hearing = true
      window.glass.onBrowserUserInput(takeOver)
    }

    return window.glass.browserRelay(view.getWebContentsId())
  }

  registry.subscribe(
    browserPageRequestsAtom,
    (requests) => {
      if (!AsyncResult.isSuccess(requests)) return

      for (const id of answering)
        if (!requests.value.some((request) => request.id === id)) answering.delete(id)

      for (const { id, threadId, sandbox, restoreLastPage } of requests.value) {
        if (answering.has(id)) continue

        answering.add(id)

        void askBrowserPage(
          threadId,
          { id, restoreLastPage },
          browserPartitionOf(threadId, sandbox),
        )
          .then(relayOf)
          .then(
            (endpoint) => reply(id, BrowserPageReady.make({ endpoint })),
            (cause: Error) => reply(id, BrowserPageRefused.make({ message: cause.message })),
          )
      }
    },
    { immediate: true },
  )

  registry.subscribe(
    workingThreadsAtom,
    (working) => {
      if (!AsyncResult.isSuccess(working)) return

      for (const threadId of agentHeldThreads())
        if (!working.value.has(threadId)) releaseBrowserPage(threadId, "agent")
    },
    { immediate: true },
  )
}
