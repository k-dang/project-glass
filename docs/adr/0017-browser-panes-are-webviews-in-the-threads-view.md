# Browser panes are webviews in the Thread's view, and agents don't drive them

**Decision.** A Thread's Browser pane is for the user: a `<webview>` beside the Thread, where they can leave
Feedback notes on the page. Agents get no tools for it. An agent that needs a browser runs its own in its
folder or Sandbox and attaches screenshots to its Report.

**Why.** Glass shipped agent-driven panes, using Playwright over CDP. Chromium paints no frames for a page that
isn't on screen, so screenshots of a hidden page hung, and every workaround cost more than a feature the
user hadn't come to rely on.

## Accepted costs

- The user and the agent see different browsers.

## Rejected

- **Letting the agent drive the pane**: as above.
- **A `WebContentsView` owned by main**: draws over the whole window, so no menu, dialog or note editor can
  sit on top of the page.
