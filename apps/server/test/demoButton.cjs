const { ipcRenderer } = require("electron")

const button = document.createElement("button")

button.type = "button"

button.className = "demo-controls"

button.setAttribute("aria-haspopup", "menu")

button.innerHTML = `
  <style>
    .demo-controls {
      position: relative;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 2px;
      width: 44px;
      padding: 6px 0;
      border: 1px dashed color-mix(in oklab, var(--foreground) 25%, transparent);
      border-radius: var(--radius);
      color: var(--muted-foreground);
      font-size: 11px;
      font-weight: 500;
      line-height: 16px;
      cursor: pointer;
      outline: none;
    }
    .demo-controls:hover { color: var(--foreground); background: color-mix(in oklab, var(--foreground) 5%, transparent); }
    .demo-controls:focus-visible { box-shadow: 0 0 0 2px var(--ring); }
    .demo-controls[data-on] {
      border: 1px solid color-mix(in oklab, var(--modified) 50%, transparent);
      color: var(--modified);
      background: color-mix(in oklab, var(--modified) 15%, transparent);
    }
    .demo-controls[data-on]::after {
      content: attr(data-on);
      position: absolute;
      top: -6px;
      right: -6px;
      width: 16px;
      border-radius: 8px;
      color: var(--background);
      background: var(--modified);
    }
  </style>
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M14 2v6a2 2 0 0 0 .245.96l5.51 10.08A2 2 0 0 1 18 22H6a2 2 0 0 1-1.755-2.96l5.51-10.08A2 2 0 0 0 10 8V2" />
    <path d="M6.453 15h11.094" />
    <path d="M8.5 2h7" />
  </svg>
  Demo`

ipcRenderer.on("demo-controls-active", (_event, active) => {
  const label = ["Demo controls", ...active].join(", ")

  button.title = label
  button.setAttribute("aria-label", label)

  if (active.length) button.dataset.on = active.length
  else delete button.dataset.on
})

button.addEventListener("click", () => {
  const { right, top } = button.getBoundingClientRect()

  ipcRenderer.send("demo-controls-open", { x: Math.round(right) + 8, y: Math.round(top) })
})

new MutationObserver(() => {
  if (!button.isConnected) document.querySelector('nav[aria-label="App areas"]')?.after(button)
}).observe(document, { childList: true, subtree: true })
