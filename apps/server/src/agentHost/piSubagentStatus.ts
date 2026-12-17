export const piSubagentStatusKey = "glass-subagents"

export const piSubagentStatusExtension = `
export default function (pi) {
  const running = new Map()
  let ui

  const show = () => {
    const shown = [...running.values()]
    ui?.setStatus(
      "${piSubagentStatusKey}",
      shown.length === 0
        ? undefined
        : "Running " + (shown.length === 1 ? "a subagent" : shown.length + " subagents") + ": " + shown.join(", "),
    )
  }

  pi.on("session_start", (_event, ctx) => {
    ui = ctx.ui
  })

  pi.events.on("subagents:started", (event) => {
    const { id, type, description } = event ?? {}
    if (typeof id !== "string" || !id || typeof type !== "string" || typeof description !== "string") return
    running.set(id, type + ": " + description)
    show()
  })

  for (const ended of ["subagents:completed", "subagents:failed"])
    pi.events.on(ended, (event) => {
      if (running.delete(event?.id)) show()
    })
}
`
