/// <reference lib="dom" />

// WARNING: Playwright sends each function's source alone to the page, so neither may use anything outside itself.

export const settledPage = () =>
  new Promise<void>((resolve, reject) => {
    let quietFrames = 0
    let scheduled: number

    const observer = new MutationObserver(() => {
      quietFrames = 0
    })

    const finish = (error?: Error) => {
      clearTimeout(timeout)
      cancelAnimationFrame(scheduled)
      observer.disconnect()

      if (error) reject(error)
      else resolve()
    }

    const frame = () => {
      const animating = document
        .getAnimations()
        .some(
          (animation) =>
            animation.playState === "running" &&
            animation.timeline === document.timeline &&
            animation.effect?.getComputedTiming().iterations !== Infinity,
        )

      quietFrames = animating ? 0 : quietFrames + 1

      if (quietFrames >= 10) finish()
      else scheduled = requestAnimationFrame(frame)
    }

    const timeout = setTimeout(() => finish(new Error("No 10 quiet frames within 5 seconds")), 5000)

    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    })
    scheduled = requestAnimationFrame(frame)
  })

export const varyingText = /(?<=glass-(?:test|run|gallery)-)[0-9A-Za-z]{6}\b|(?<=127\.0\.0\.1:)\d+/g

export const scrubVaryingText = (varyingSource: string) => {
  const varying = new RegExp(varyingSource, "g")

  const stableText = (node: Node) => {
    const parent = node.parentElement

    if (parent?.closest("time")) return "0s"

    if (parent?.dataset.slot === "storage-size") return "0 B"

    if (parent?.dataset.slot === "storage-share") return "0%"

    return node.nodeValue?.replaceAll(varying, (id) => id.replaceAll(/[0-9A-Za-z]/g, "0"))
  }

  const steady = (node: Node) => {
    const text = stableText(node)

    if (text !== undefined && text !== node.nodeValue) node.nodeValue = text
  }

  const scrubWithin = (root: Node) => {
    if (root.nodeType === Node.TEXT_NODE) return steady(root)

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)

    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) steady(node)
  }

  scrubWithin(document.body)

  new MutationObserver((records) => {
    for (const record of records)
      if (record.type === "characterData") steady(record.target)
      else record.addedNodes.forEach(scrubWithin)
  }).observe(document.body, { subtree: true, childList: true, characterData: true })
}
