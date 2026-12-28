// @vitest-environment happy-dom
import { afterEach, expect, it } from "vite-plus/test"
import { findQuote, passageIn, reselect, surroundingsOf } from "./replySelection"

afterEach(() => {
  document.getSelection()?.removeAllRanges()
  document.body.replaceChildren()
})

const show = (html: string) => {
  document.body.innerHTML = `<div data-message-id="turn-1">${html}</div>`

  return document.body
}

const text = (selector: string) => {
  const child = document.querySelector(selector)?.firstChild

  if (!(child instanceof Text)) throw new Error(`No text in ${selector}`)

  return child
}

const select = (from: Text, start: number, to: Node, end: number) => {
  const selection = document.getSelection()!
  selection.setBaseAndExtent(from, start, to, end)

  return selection
}

it("takes a triple click whose selection ends at the start of the block after the reply", () => {
  const root = show(
    `<div data-agent-reply><p id="a">Retries wait 2 s.</p></div><p id="b">Thanks</p>`,
  )

  const passage = passageIn(root, select(text("#a"), 0, text("#b"), 0))

  expect(passage?.text).toBe("Retries wait 2 s.")
  expect(passage?.end).toEqual({ text: text("#a"), offset: 17 })
})

it("takes no selection that reaches past one reply", () => {
  const root = show(
    `<p id="mine">Why?</p><div data-agent-reply><p id="a">One</p></div><pre id="tool">ls</pre><div data-agent-reply><p id="b">Two</p></div>`,
  )

  expect(passageIn(root, select(text("#a"), 0, text("#b"), 2))).toBeNull()
  expect(passageIn(root, select(text("#mine"), 0, text("#a"), 2))).toBeNull()
  expect(passageIn(root, select(text("#tool"), 0, text("#tool"), 2))).toBeNull()
})

it("selects a passage again after a streaming reply rewrites its text, unless the passage changed", () => {
  const root = show(`<div data-agent-reply><p id="a">Retries wait</p></div>`)
  const selection = select(text("#a"), 0, text("#a"), 7)
  const passage = passageIn(root, selection)!

  text("#a").data = "Retries wait 2 s."
  selection.removeAllRanges()

  expect(reselect(passage, selection)).toBe(true)
  expect(selection.toString()).toBe("Retries")

  text("#a").data = "Rewrote it all"

  expect(reselect(passage, selection)).toBe(false)
  expect(selection.toString()).toBe("")
})

it("selects a passage again once its text comes back, though a Range would have lost its place", () => {
  const root = show(`<div data-agent-reply><p id="a">Retries wait</p></div>`)
  const selection = select(text("#a"), 0, text("#a"), 7)
  const passage = passageIn(root, selection)!

  text("#a").data = ""
  expect(reselect(passage, selection)).toBe(false)

  text("#a").data = "Retries wait 2 s."
  expect(reselect(passage, selection)).toBe(true)
  expect(selection.toString()).toBe("Retries")
})

it("finds the quoted one of two equal passages by the text around it, after the reply is shown anew", () => {
  const reply = `<div data-agent-reply><p>Before: <b>wait</b> 2 s.</p><p id="b">After: <b id="c">wait</b> 2 s.</p></div>`
  const passage = passageIn(show(reply), select(text("#c"), 0, text("#c"), 4))!
  const quote = { text: passage.text, ...surroundingsOf(passage) }

  const found = findQuote(show(reply), quote)

  expect(found?.toString()).toBe("wait")
  expect(found?.startContainer).toBe(text("#c"))
})

it("finds a passage that spans blocks, and none once the reply changed", () => {
  const quote = { before: "", text: "One\n\nTwo", after: "" }

  expect(
    findQuote(show(`<div data-agent-reply><p>One</p>\n<ul><li>Two</li></ul></div>`), quote),
  ).not.toBeNull()

  expect(findQuote(show(`<div data-agent-reply><p>One</p></div>`), quote)).toBeNull()
})
