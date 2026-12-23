// oxlint-disable-next-line import/default -- Vite builds `?worker` imports into a worker constructor the import plugin can't see.
import HighlightWorker from "./highlight.worker.ts?worker"
import { type HighlightedCode, type HighlightRequest, type HighlightToken } from "./highlightEngine"
import { grammarName, knownLanguage } from "./highlightLanguages"

export type { HighlightToken }

export type Highlighter = {
  highlight(code: string): Promise<HighlightedCode>
}

type WorkerReply =
  | { readonly id: number; readonly ok: true; readonly loaded: boolean }
  | { readonly id: number; readonly ok: true; readonly highlighted: HighlightedCode | null }
  | { readonly id: number; readonly ok: false }

const loaded = new Map<string, Highlighter>()

let worker: Worker | undefined

let nextId = 0

const pending = new Map<number, { resolve: (reply: WorkerReply) => void; reject: () => void }>()

const getWorker = () => {
  if (typeof Worker === "undefined") {
    return undefined
  }

  if (worker === undefined) {
    worker = new HighlightWorker()
    worker.addEventListener("message", (event: MessageEvent<WorkerReply>) => {
      const waiter = pending.get(event.data.id)

      if (waiter === undefined) {
        return
      }

      pending.delete(event.data.id)

      if (event.data.ok) {
        waiter.resolve(event.data)
      } else {
        waiter.reject()
      }
    })
    worker.addEventListener("error", () => {
      for (const waiter of pending.values()) {
        waiter.reject()
      }

      pending.clear()
      worker?.terminate()
      worker = undefined
    })
  }

  return worker
}

const ask = (request: HighlightRequest) =>
  new Promise<WorkerReply>((resolve, reject) => {
    const current = getWorker()

    if (current === undefined) {
      reject()

      return
    }

    pending.set(request.id, { resolve, reject })
    current.postMessage(request, [])
  })

const highlightOffThread = async (language: string, code: string) => {
  const current = getWorker()

  if (current === undefined) {
    const { highlightCode } = await import("./highlightEngine")
    const highlighted = await highlightCode(language, code)

    if (highlighted === null) {
      throw new Error("Unknown language")
    }

    return highlighted
  }

  const reply = await ask({
    id: ++nextId,
    kind: "highlight",
    language,
    code,
  })

  if (!reply.ok || !("highlighted" in reply) || reply.highlighted === null) {
    throw new Error("Highlight failed")
  }

  return reply.highlighted
}

const highlighterFor = (language: string): Highlighter => ({
  highlight(code) {
    return highlightOffThread(language, code)
  },
})

export async function loadHighlighter(language: string) {
  if (!knownLanguage(language)) {
    return null
  }

  const lang = grammarName(language)
  const current = getWorker()

  if (current === undefined) {
    const { loadLanguage } = await import("./highlightEngine")

    if (!(await loadLanguage(language))) {
      return null
    }
  } else {
    const reply = await ask({ id: ++nextId, kind: "load", language })

    if (!reply.ok || !("loaded" in reply) || !reply.loaded) {
      return null
    }
  }

  const ready = loaded.get(lang) ?? highlighterFor(lang)
  loaded.set(lang, ready)

  return ready
}
