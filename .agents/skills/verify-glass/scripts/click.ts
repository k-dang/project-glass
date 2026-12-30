import { Schema } from "effect"
import type { Cdp } from "./cdp.ts"
import { fail } from "./run.ts"

export const CLICK_MARK = "glass-verify click: "

export const SHOWN_MARK = "glass-verify shown: "

export const jsClick = async (page: Cdp, selector: string, text?: string, until?: string) => {
  const target = `${selector}${text === undefined ? "" : ` "${text}"`}`

  const shownMs = await page.evaluate(
    `(async () => {
      const text = ${JSON.stringify(text ?? "")}
      const until = ${JSON.stringify(until ?? null)}
      const element = [...document.querySelectorAll(${JSON.stringify(selector)})].find(
        (candidate) => candidate.textContent.includes(text),
      )
      if (element === undefined) return "missing"
      const shows = () => document.body.textContent.includes(until)
      if (until !== null && shows()) return "already shown"
      performance.mark(${JSON.stringify(CLICK_MARK + target)})
      const started = performance.now()
      element.click()
      if (until === null) return null
      if (!shows()) {
        await new Promise((resolve, reject) => {
          const observer = new MutationObserver(() => {
            if (!shows()) return
            observer.disconnect()
            clearTimeout(timer)
            resolve()
          })
          const timer = setTimeout(() => {
            observer.disconnect()
            reject(new Error(\`"\${until}" did not show within 10s\`))
          }, 10000)
          observer.observe(document.body, { subtree: true, childList: true, characterData: true })
        })
      }
      performance.mark(${JSON.stringify(SHOWN_MARK)} + until)
      return performance.now() - started
    })()`,
    Schema.Union([Schema.Literals(["missing", "already shown"]), Schema.Number, Schema.Null]),
  )

  if (shownMs === "missing") return fail(`nothing matches ${target}`)

  if (shownMs === "already shown")
    return fail(`"${until}" shows before the click; pick text the click brings`)

  return `Clicked ${target}${shownMs === null ? "" : `; "${until}" showed after ${shownMs.toFixed(1)}ms`}`
}
