/// <reference lib="dom" />

// WARNING: Playwright sends each function's source alone to the page, so neither may use anything outside itself.

export const settledPage = (limit: number) => {
  const running = document
    .getAnimations()
    .filter(
      (animation) =>
        animation.playState === "running" &&
        animation.timeline === document.timeline &&
        animation.effect?.getComputedTiming().iterations !== Infinity,
    )

  const finished = Promise.all(
    running.map((animation) => animation.finished.catch(() => undefined)),
  )

  const quiet = finished.then(
    () =>
      new Promise<void>((done) => {
        let frames = 0

        const observer = new MutationObserver(() => {
          frames = 0
        })

        const frame = () => {
          frames += 1

          if (frames < 10) {
            requestAnimationFrame(frame)

            return
          }

          observer.disconnect()
          done()
        }

        observer.observe(document.body, {
          subtree: true,
          childList: true,
          attributes: true,
          characterData: true,
        })
        requestAnimationFrame(frame)
      }),
  )

  return Promise.race([quiet, new Promise((done) => setTimeout(done, limit))])
}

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
