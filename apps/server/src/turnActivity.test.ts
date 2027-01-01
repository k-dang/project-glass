import { assert, it } from "@effect/vitest"
import { FilePage, PageElement, PageNote, PageText, WebPage } from "@glass/contracts"
import { feedbackText } from "./turnActivity"

it("says which part of a page a Feedback note points at", () => {
  const onText = new PageNote({
    id: "page-1",
    page: FilePage.make({ path: "docs/plan.html" }),
    part: PageText.make({
      selector: "#limits > p",
      heading: "Limits",
      excerpt: "a refill of five per minute",
    }),
    text: "Make this ten",
  })

  const onElement = new PageNote({
    id: "page-2",
    page: WebPage.make({ url: "http://localhost:3000/flow" }),
    part: PageElement.make({
      label: "Box “Token bucket”",
      selector: "#flow > div",
      heading: null,
      excerpt: "Token bucket",
    }),
    text: "Say where this lives",
  })

  assert.strictEqual(
    feedbackText([onText, onElement]),
    "docs/plan.html on “a refill of five per minute” under “Limits”: Make this ten / http://localhost:3000/flow on Box “Token bucket”: Say where this lives",
  )
})
