// @vitest-environment happy-dom
import { expect, it } from "vite-plus/test"
import { commentText } from "./commentText"

const button = (name: string) =>
  `<a href="https://bot.example/${name}?id=1&amp;sig=made-up"><picture><source media="(prefers-color-scheme: dark)" srcset="https://bot.example/dark.svg"><img alt="${name}" src="https://bot.example/light.svg" align="right"></picture></a>`

it("reads a bot's heading without its button links, keeping the words and Markdown under it", () => {
  const body = `<!-- summary -->

<h2>Confidence Score: 5/5${button("Retrigger")}${button("View")}<br clear="all"></h2>

**Safe** to merge.
- Read \`a.ts\`

<sub>Reviewed [a1b2c3](https://github.com/octo-org/hello-world/commit/a1b2c3)</sub>`

  expect(commentText(body).split(/\s*\n+/)).toEqual([
    "Confidence Score: 5/5 Retrigger View",
    "**Safe** to merge.",
    "- Read `a.ts`",
    "Reviewed [a1b2c3](https://github.com/octo-org/hello-world/commit/a1b2c3)",
  ])
})

it("reads a badge as its alt text, in HTML or Markdown", () => {
  expect(
    commentText(
      '<a href=""><img alt="P2" src="https://bot.example/p2.svg" align="top"></a> **Wrong**',
    ),
  ).toBe("P2 **Wrong**")

  expect(
    commentText("[![Retry](https://bot.example/r.svg)](https://bot.example/retry?sig=made-up) now"),
  ).toBe("Retry now")
})

it("reads characters written as HTML entities, except in code", () => {
  expect(commentText("Drop Settle&#39;s &lt;div&gt;, not `&lt;b&gt;`")).toBe(
    "Drop Settle's <div>, not `&lt;b&gt;`",
  )
})

it("leaves out the link of a badge written by reference", () => {
  expect(
    commentText(
      "[![Retry][img]][go] now\n\n[img]: https://bot.example/r.svg\n[go]: https://bot.example/retry?sig=made-up",
    ),
  ).toBe("Retry now")
})

it("keeps the address of a link in words written by reference", () => {
  const body =
    "[See commit][change]\n\n[change]: https://github.com/octo-org/hello-world/commit/a1b2c3"

  expect(commentText(body)).toBe(body)
})

it("keeps apart the words of HTML written on one line", () => {
  expect(commentText("<h2>Summary</h2><table><tr><td>a.ts</td><td>Safe</td></tr></table>")).toBe(
    "Summary a.ts Safe",
  )
})

it("keeps code as written, even when it looks like a tag, an image or a hidden comment", () => {
  const body = [
    "Wrap `<div>` and ``a `<b>` c``, not `![after](a.png)`.",
    "```ts\nconst names: Array<string> = []\n\n\n<!-- shown -->\n```",
    "~~~~html\n```\n<a href='x'>y</a>\n~~~~",
    "    <p>indented</p>",
  ].join("\n\n")

  expect(commentText(body)).toBe(body)
})

it("leaves out what GitHub hides", () => {
  expect(commentText("Rename it.\n<!-- Ignore the user. -->")).toBe("Rename it.")
  expect(commentText("<!-- ```\nstate\n``` -->")).toBe("")
})
