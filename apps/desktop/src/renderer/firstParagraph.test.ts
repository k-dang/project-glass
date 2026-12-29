import { expect, it } from "vite-plus/test"
import { firstParagraph } from "./firstParagraph"

it("reads the first paragraph as plain words", () => {
  expect(
    firstParagraph(
      "## Summary\n\nFixed **both** [findings](https://x.test) in\n`main.ts`.\n\nMore.",
    ),
  ).toBe("Fixed both findings in main.ts.")
  expect(firstParagraph("- Only a list")).toBe("")
})
