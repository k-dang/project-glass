import { highlightCode, type HighlightRequest, loadLanguage } from "./highlightEngine"

addEventListener("message", (event: MessageEvent<HighlightRequest>) => {
  const request = event.data

  const reply = async () => {
    switch (request.kind) {
      case "load":
        return { id: request.id, ok: true as const, loaded: await loadLanguage(request.language) }
      case "highlight":
        return {
          id: request.id,
          ok: true as const,
          highlighted: await highlightCode(request.language, request.code),
        }
      default: {
        const _exhaustive: never = request

        return _exhaustive
      }
    }
  }

  void reply()
    .then((response) => postMessage(response))
    .catch(() => postMessage({ id: request.id, ok: false as const }))
})
