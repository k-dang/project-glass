# Browser panes are webviews in the Thread's view, and agents don't drive them

A Thread's Browser pane is for the user: a page beside the Thread, at an address they typed, where
the user can also leave Feedback notes on the page. Its page is a `<webview>` rendered inside the
pane. It stays loaded behind another tab of the side panel, and hiding the panel unloads it. Leaving
the Thread closes the pane and its page. Reopening it loads the Thread's last address again. The
Artifact view shows each of a Thread's HTML files and local pages in a `<webview>` of its own, which
stays loaded while the user pages to another Artifact, closes with the view, and leaves the pane's
address alone.

A Thread's agent has no tools for the pane. An agent that needs a browser runs its own, such as
headless Playwright, inside its Thread's folder or Sandbox, and attaches the screenshots it saves
there to its Report by their paths. A page note reaches the agent as text, with the page's address
and the part's selector and excerpt, so the agent can open the same page in its own browser.

## Considered options

- **Let the agent drive the pane's page with Playwright over CDP**: Glass shipped this, with the
  page kept alive outside the Thread's view so the agent could use it while the user looked
  elsewhere. But Chromium paints no frames for a page that isn't on screen, so the agent's
  screenshots of a hidden page waited for a frame that never came, and keeping hidden pages
  painting meant either drawing them invisibly all the time or painting them behind Glass's window
  on demand, which still hung when the window was covered. The relay, take-over and page requests
  it needed outweighed a feature the user hadn't come to rely on.
- **A `WebContentsView` owned by main**: Electron's recommended replacement for `<webview>`, but
  it draws over the whole window, so no Glass UI can sit over the page: not the Feedback note
  editor, the Command menu, menus, toasts, or dialogs.

## Consequences

- The user and the agent see different browsers; the agent's screenshots are only as faithful as
  its own browser.
- A Report's pictures are copies of PNG files from the Thread's folder, read through its agent
  host, so a Sandbox Thread's pictures work the same as a local one's.
