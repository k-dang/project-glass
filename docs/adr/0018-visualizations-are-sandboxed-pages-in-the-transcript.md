# Visualizations are sandboxed pages shown inline, served from a copy Glass keeps

**Decision.** An agent shows a Visualization with a Glass tool. The backend keeps a finished copy of the page,
local images included, and the transcript shows it in a frame sandboxed to an opaque origin.

**Why.** The page is the agent's own HTML and scripts, and Glass's window holds the backend's secret. A copy
stays as it was shown, however the file changes later, and works the same from a Sandbox.

## Accepted costs

- **A page can still reach this device through DNS rebinding.** Main refuses names that resolve to this
  device or a private network, but Chromium resolves the name again to connect. The Sandbox Browser pane
  closes that gap with a proxy (ADR 0023); this page can't, since it loads in Glass's own session.
- The agent can't check a page before showing it.

## Rejected

- **The HTML only in the tool call**: a page from a file would change or vanish with the file.
- **The Browser pane**: beside the Thread rather than in the reply, and live rather than as shown.
- **A `srcdoc` or `blob:` frame**: inherits the window's Content Security Policy, which blocks its scripts.
- **Measuring pages in a headless browser**: Glass has one client, so the frame measures the live page.
