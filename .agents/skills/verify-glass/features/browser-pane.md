# Browser pane

A Thread's Browser pane shows a web page beside the Chat. The user opens it from the Thread's Details (Browser) or the Command menu (Open Browser) and types an address. A `localhost` link or an HTML file the agent named opens the same kind of page in the Artifact view instead, apart from the pane and its last address. The pane has an address bar, Previous page, Next page, Reload, Open in your browser, and Open DevTools, and it remembers each Thread's last address on this device. Pop-ups open in their own window. In a Sandbox Thread's pane `localhost` is its Sandbox, its pages can't reach this device or a private network, and it keeps its own sign-ins. A pane loads only Thread files of the place it runs in, and a page can read only its own Thread's files.

## Sub-features

- Typing an address loads it; `localhost:3000` becomes `http://`, anything else `https://`; `file:` and other schemes are refused.
- A `localhost` link in a Thread's transcript opens in the Artifact view, with the same controls.
- An HTML file named by the agent loads there from the Thread's folder, and reloads when the next Turn ends.
- Switching to another tab of the side panel keeps the page loaded. Hiding the panel or closing the tab unloads it, and reopening the pane on the same Thread shows the last address.
- A Sandbox Thread's pane loads `localhost`, `127.0.0.1`, `[::1]` and `.localhost` names from its Sandbox on any port, and a websocket the page opens there stays open. Its pages' requests to this device's LAN or Tailscale addresses, or a name resolving to one, never arrive (`net::ERR_EMPTY_RESPONSE` over http, `net::ERR_TUNNEL_CONNECTION_FAILED` over https).
- With the Sandbox's agent host not connected, a `localhost` page shows "This Thread's Sandbox is stopped"; with it connected and nothing on the port, the browser's own error page shows. Opening a page never wakes a Sandbox.
- Two Sandbox Threads don't share cookies; removing a Sandbox Thread deletes its sign-ins.
- A page's `fetch` of another Thread's `glass-file://` address fails; opening a local Thread's file in a Sandbox pane, or the reverse, shows "This Thread is gone."

## How to get to it (user POV)

Open a Thread and choose Browser in its Details, which float in the Chat's corner while it is at least 1008px wide and otherwise sit behind the Details button; or press Ctrl+D (⌘D on macOS), then B. For the Artifact view, click a `localhost` link in the agent's reply.

## Driving it with glass-verify

1. Serve a page on this device, e.g. `python3 -m http.server 47321 --bind 127.0.0.1` in a scratch folder holding an `index.html` with a link and a `target="_blank"` link. `node $V launch --demo`, doctor.
2. In Threads, open the seeded pi Thread `Look around the repository`. Send `The app is at [the app](http://localhost:47321/)`. The demo agent echoes the message, so its reply holds a link: `wait --text "the app”."` for the whole reply, then `click --role link --name "the app"`. The Artifact view opens on the page. Screenshot, then `press --key Escape`.
3. Open Browser from the Details. `type --role textbox --name Address --text "localhost:47321"`, `press --key Enter`. `snapshot page --pane` shows the page's own tree. Follow its link with `click --pane --role link --name <name>`, then `Previous page` and `Next page`.
4. Click the pop-up link with `click --pane`: `/json/list` gains a `page` target for it, without a `glass-page-notes` element.
5. New Thread, Where the Thread runs: `Fake Sandboxes`, send `Say hello`, `wait --text "Fake reply"`. Open Browser and type `localhost:47321`: the pane's heading becomes the page's title, since a fake Sandbox runs on this device. Kill the pid in `.verify/<id>/state/home/.project-glass/demo/sandboxes/<thread id>/host.json`, `wait --text "Can't reach its Sandbox"`, click Reload: `wait --text "Sandbox is stopped"`. In another Sandbox Thread, load `wikipedia.org`, then raw CDP `Page.navigate` the `webview` target to `http://<this device's LAN address>:47321/`: it fails with `net::ERR_EMPTY_RESPONSE`, and the server logs no request. A `fetch` from an https page can't test this, since mixed content blocks it first.

## Gotchas

- Glass's window has its own Back and Forward buttons; the pane's are Previous page and Next page.
- The page itself is outside the window's accessibility tree; `wait --text` sees only the pane's heading and address, so add `--pane` to wait for the page's own text.
- `example.com` may not resolve on this machine; use `wikipedia.org` for a public page.
- A fake Sandbox runs on this device, so its `localhost` is this device's; only the proxy's unit tests prove the pane can't reach this device.
