# Renderer

`profile` measures the renderer's own time as you drive a workload. To capture a profile, start it, then drive the workload with `js-click` from a second shell. Each `js-click` takes a few seconds to start, so leave the window room.

```sh
node $V js-click --selector 'nav a[aria-label="Dashboard"]'                     # start from elsewhere
node $P profile --seconds 25 --out open-thread                                  # shell 1
node $V js-click --selector 'nav a[aria-label="Threads"]' --until "scale/rate-limiter-499"   # shell 2
node $V js-click --selector 'a[aria-label="scale/session-timeout-500"]' --until "Step 40:"
```

It records a CDP trace of the window with V8's CPU sampler on, saved as `evidence/<out>.trace.json` (open it in DevTools' Performance panel) and the main thread's samples as `evidence/<out>.cpuprofile`. The report has four sections:

- **Clicks**: one row per `js-click` in the window, timed from the click to the first frame presented after the main thread's next commit (`next frame`), and with `--until`, to the first frame presented after the text appeared (`shown frame`). `js-click` leaves a `performance.mark` at the click and when the text appears; the frames come from the trace's `PipelineReporter` events, so a time is accurate to about a frame. `--until` text must not show before the click: `js-click` refuses it, since it would time nothing. Use `shown frame` for anything that loads data first, such as opening a Thread; `next frame` is only the first response.
- **Long tasks**: main-thread tasks over 50ms, longest first, with the time in them spent on style and on layout and the script function with the most self time.
- **Style recalculations** (only with `--invalidations`): the ten longest, with how many elements each restyled and what caused it: the reason, how many nodes it invalidated and the script that did it. `WHOLE PAGE` means the change invalidated everything under `<html>`, usually through a `:has()` rule. The tracking slows the page, so leave it off when timing.
- **CPU**: the main thread's self time by function, then by owner: `app` for `apps/desktop/src`, a package name for its `node_modules`, `native` for DOM and V8 built-ins. Functions are mapped to source through the renderer's source maps. A native function is shown with the script function that called it, so a forced style recalc reads as `getPropertyValue ← <caller>`. `(program)` is the browser's own work outside script (style, layout, paint); the long-task columns split it.

React commit time is not measured: production React reports none, and React's own timing needs its profiling build, which Glass doesn't ship. The `react-dom` owner row is the stand-in. `--until` checks `document.body.textContent` on every DOM mutation until the text shows, which adds a little main-thread time to that click.
