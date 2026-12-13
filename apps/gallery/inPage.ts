/// <reference lib="dom" />

// WARNING: Playwright sends each function's source alone to the page, so neither may use anything outside itself.

// WARNING: An Animation's finished promise can stay pending after it has finished, so each frame reads playState instead.
export const settledPage = () =>
  new Promise<void>((done) => {
    let quietFrames = 0
    let waiting = true

    const observer = new MutationObserver(() => {
      quietFrames = 0
    })

    const settled = () => {
      waiting = false
      clearTimeout(timeout)
      observer.disconnect()
      done()
    }

    const frame = () => {
      if (!waiting) return

      const animating = document
        .getAnimations()
        .some(
          (animation) =>
            animation.playState === "running" &&
            animation.timeline === document.timeline &&
            animation.effect?.getComputedTiming().iterations !== Infinity,
        )

      quietFrames = animating ? 0 : quietFrames + 1

      if (quietFrames >= 10) settled()
      else requestAnimationFrame(frame)
    }

    const timeout = setTimeout(settled, 5000)

    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    })
    requestAnimationFrame(frame)
  })

export const varyingText =
  /(?<=agent\/)[0-9a-f]{8}\b|(?<=glass-test-)[0-9A-Za-z]{6}\b|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|(?<=127\.0\.0\.1:)\d+/g

export const storageSizes = /\d+(?:\.\d+)? ?(?:B|KB|MB|GB)\b|\b\d+%/g

export const scrubVaryingText = ([varyingSource, storageSource]: readonly [string, string]) => {
  const varying = new RegExp(varyingSource, "g")
  const storage = new RegExp(storageSource, "g")
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)

  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const parent = node.parentElement
    const inStorage = parent?.closest("section")?.querySelector("h2")?.textContent === "Storage"
    const text = node.nodeValue?.replaceAll(varying, (id) => id.replaceAll(/[0-9A-Za-z]/g, "0"))

    const steadyText =
      parent?.closest("time") !== null
        ? "0s"
        : inStorage
          ? text?.replaceAll(storage, (size) => size.replaceAll(/[0-9A-Za-z]/g, "0"))
          : text

    if (steadyText !== undefined && steadyText !== node.nodeValue) node.nodeValue = steadyText
  }
}
