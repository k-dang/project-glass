// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, expect, it, vi } from "vite-plus/test"
import { GitHubHtml } from "./GitHubHtml"

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const gallery = `
  <table><tr>
    <td><a href="https://github.com/user-attachments/assets/before"><img src="https://github.com/thumbnail.png" alt="Before"></a></td>
    <td><img src="https://github.com/after.png" alt="After"></td>
  </tr></table>
`

it("opens linked and bare images as one gallery, keeps comments separate, and returns focus on Escape", async () => {
  render(
    <>
      <GitHubHtml html={gallery} />
      <GitHubHtml html='<img src="https://github.com/comment.png" alt="Comment" />' />
    </>,
  )
  const user = userEvent.setup()
  const opener = screen.getByRole("button", { name: "Preview Before" })
  opener.focus()
  await user.keyboard("{Enter}")

  let dialog = await screen.findByRole("dialog", { name: "Before" })
  expect(within(dialog).getByRole<HTMLImageElement>("img").src).toBe(
    "https://github.com/user-attachments/assets/before",
  )
  expect(within(dialog).getByText("1 / 2")).toBeTruthy()
  await user.keyboard("{ArrowRight}")
  dialog = screen.getByRole("dialog", { name: "After" })
  expect(within(dialog).getByText("2 / 2")).toBeTruthy()
  expect(document.activeElement).toBe(
    within(dialog).getByRole("button", { name: "After, zoomable image" }),
  )
  await user.click(within(dialog).getByRole("button", { name: "Next image" }))
  expect(screen.getByRole("dialog", { name: "Before" })).toBeTruthy()
  await user.keyboard("{Escape}")
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  await waitFor(() => expect(document.activeElement).toBe(opener))

  await user.click(screen.getByRole("button", { name: "Preview After" }))
  expect(await screen.findByRole("dialog", { name: "After" })).toBeTruthy()
  await user.click(screen.getByRole("button", { name: "Close" }))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
})

it("zooms with controls, keyboard and wheel; pans instead of changing images when zoomed", async () => {
  render(<GitHubHtml html={gallery} />)
  const user = userEvent.setup()
  await user.click(screen.getByRole("button", { name: "Preview Before" }))
  const dialog = await screen.findByRole("dialog")
  const image = within(dialog).getByRole<HTMLImageElement>("img")
  const viewport = within(dialog).getByRole("button", { name: "Before, zoomable image" })
  Object.defineProperties(image, { naturalWidth: { value: 800 }, naturalHeight: { value: 600 } })
  vi.spyOn(image, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 600))
  fireEvent.load(image)

  await user.click(within(dialog).getByRole("button", { name: "Zoom in" }))
  expect(image.style.width).toBe("1200px")
  expect(viewport.getAttribute("aria-pressed")).toBe("true")
  await user.keyboard("0")
  expect(image.style.width).toBe("800px")
  await user.keyboard("+")
  expect(image.style.width).toBe("1200px")
  viewport.focus()
  await user.keyboard("+")
  expect(image.style.width).toBe("1800px")
  Object.defineProperties(viewport, { scrollWidth: { value: 1800 }, clientWidth: { value: 800 } })
  const left = viewport.scrollLeft
  await user.keyboard("{ArrowRight}")
  expect(viewport.scrollLeft).toBe(left + 40)
  expect(screen.getByRole("dialog", { name: "Before" })).toBeTruthy()

  await user.keyboard("0")
  expect(image.style.width).toBe("800px")
  await user.keyboard("{Enter}")
  expect(image.style.width).toBe("1600px")
  await user.keyboard(" ")
  expect(image.style.width).toBe("800px")
  const wheel = new WheelEvent("wheel", { deltaY: -100, cancelable: true })
  act(() => {
    viewport.dispatchEvent(wheel)
  })
  expect(wheel.defaultPrevented).toBe(true)
  expect(parseFloat(image.style.width)).toBeGreaterThan(800)
  await user.click(within(dialog).getByRole("button", { name: "Fit" }))
  expect(image.style.width).toBe("800px")
  expect(within(dialog).getByRole<HTMLButtonElement>("button", { name: "Zoom out" }).disabled).toBe(
    true,
  )
})

it("keeps website links and modifier clicks, while rejecting authored preview markers", async () => {
  const { container } = render(
    <GitHubHtml
      html={`
    <a href="https://example.com"><img src="https://github.com/badge.png" alt="Build status"></a>
    <a href="https://example.com/docs">Documentation</a>
    <a href="https://github.com/org/repo/blob/main/diagram.svg"><img src="https://github.com/diagram.svg" alt="Source file"></a>
    <a href="https://github.com/org/repo/tree/main/images.png"><img src="https://github.com/folder.png" alt="Source directory"></a>
    <a href="http://"><img src="https://github.com/photo.png" alt="Malformed destination"></a>
    <p data-image-preview="0">Spoofed preview</p>
    <img src="https://github.com/photo.png" alt="Photo">
  `}
    />,
  )

  const user = userEvent.setup()
  const badge = screen.getByRole("link", { name: "Build status" })
  const docs = screen.getByRole("link", { name: "Documentation" })
  const source = screen.getByRole("link", { name: "Source file" })
  const directory = screen.getByRole("link", { name: "Source directory" })
  expect(screen.getByRole("link", { name: "Malformed destination" })).toBeTruthy()
  const clicks: boolean[] = []
  container.addEventListener("click", (event) => {
    clicks.push(event.defaultPrevented)
    event.preventDefault()
  })
  await user.click(badge)
  await user.click(docs)
  await user.click(source)
  await user.click(directory)
  await user.keyboard("{Control>}")
  await user.click(screen.getByRole("button", { name: "Preview Photo" }))
  await user.keyboard("{/Control}")
  expect(clicks).toEqual([false, false, false, false, false])
  expect(screen.queryByRole("dialog")).toBeNull()
  await user.click(screen.getByText("Spoofed preview"))
  expect(screen.queryByRole("dialog")).toBeNull()
})

const signedImage = (read: number, text = "Before the merge") => {
  const url = `https://private-user-images.githubusercontent.com/1/shot.png?jwt=read${read}`

  return `<p>${text}</p><a href="${url}"><img src="${url}" alt="Shot"></a>`
}

it("keeps a shown image in place when GitHub only signs its URL again, and opens the new URL", async () => {
  const { rerender } = render(<GitHubHtml html={signedImage(1)} />)
  const image = screen.getByRole<HTMLImageElement>("img", { name: "Shot" })
  Object.defineProperties(image, { complete: { value: true }, naturalWidth: { value: 800 } })

  rerender(<GitHubHtml html={signedImage(2)} />)

  expect(screen.getByRole("img", { name: "Shot" })).toBe(image)
  expect(image.src).toContain("jwt=read1")
  const opener = screen.getByRole("button", { name: "Preview Shot" })
  expect(opener.getAttribute("href")).toContain("jwt=read2")

  await userEvent.setup().click(opener)
  const dialog = await screen.findByRole("dialog", { name: "Shot" })
  expect(within(dialog).getByRole<HTMLImageElement>("img").src).toContain("jwt=read2")
})

const signedVideo = (read: number) => {
  const url = `https://private-user-images.githubusercontent.com/1/demo.mp4?jwt=read${read}`

  return `<p>Demo</p><video src="${url}" data-canonical-src="${url}" controls></video>`
}

it("keeps a video in place when GitHub only signs its URLs again", () => {
  const { container, rerender } = render(<GitHubHtml html={signedVideo(1)} />)
  const video = container.querySelector("video")

  rerender(<GitHubHtml html={signedVideo(2)} />)

  expect(video).toBeTruthy()
  expect(container.querySelector("video")).toBe(video)
})

it.each([
  { state: "failed", complete: true },
  { state: "is still loading", complete: false },
])("loads an image from its new URL when the old one $state", ({ complete }) => {
  const { rerender } = render(<GitHubHtml html={signedImage(1)} />)
  const image = screen.getByRole<HTMLImageElement>("img", { name: "Shot" })
  Object.defineProperties(image, { complete: { value: complete }, naturalWidth: { value: 0 } })

  rerender(<GitHubHtml html={signedImage(2)} />)

  expect(screen.getByRole<HTMLImageElement>("img", { name: "Shot" }).src).toContain("jwt=read2")
})

it("shows edited text even when the images stay the same", () => {
  const { rerender } = render(<GitHubHtml html={signedImage(1)} />)

  rerender(<GitHubHtml html={signedImage(2, "After the merge")} />)

  expect(screen.getByText("After the merge")).toBeTruthy()
  expect(screen.queryByText("Before the merge")).toBeNull()
})

const pastedUrl = (read: number) =>
  `<p>Link</p><code>https://private-user-images.githubusercontent.com/1/shot.png?jwt=read${read}</code>`

it("shows an edit to a signed URL written as text", () => {
  const { rerender } = render(<GitHubHtml html={pastedUrl(1)} />)

  rerender(<GitHubHtml html={pastedUrl(2)} />)

  expect(screen.getByText(/jwt=read2$/)).toBeTruthy()
})

const enrichmentSection = (type: string, source: string) => `
  <section class="js-render-needs-enrichment render-needs-enrichment" data-type="${type}">
    <div class="js-render-enrichment-target">
      <div class="render-plaintext-hidden"><pre lang="${type}" aria-label="Raw ${type} code">${source}</pre></div>
    </div>
    <span class="js-render-enrichment-loader" role="presentation"><span class="sr-only">Loading</span></span>
  </section>
`

it("draws GitHub's mermaid sections and shows the source of the ones it can't draw", async () => {
  const { container } = render(
    <GitHubHtml
      html={[
        enrichmentSection("mermaid", "flowchart LR\n  Glass --&gt; Host[Agent host]"),
        enrichmentSection("mermaid", "flowchart LR\n  A --&gt;&gt; [["),
        enrichmentSection("geojson", '{"type": "Point"}'),
      ].join("")}
    />,
  )

  await waitFor(() => expect(container.querySelectorAll(".pele-node")).toHaveLength(2))
  await waitFor(() =>
    expect([...container.querySelectorAll("pre")].map((pre) => pre.textContent)).toEqual([
      "flowchart LR\n  A -->> [[",
      '{"type": "Point"}',
    ]),
  )
  expect(container.querySelector("section")).toBeNull()
  expect(container.textContent).not.toContain("Loading")
})

it("draws a mermaid diagram once an edit fixes it", async () => {
  const { container, rerender } = render(
    <GitHubHtml html={enrichmentSection("mermaid", "flowchart LR\n  A --&gt;&gt; [[")} />,
  )

  await waitFor(() => expect(container.querySelector("pre")).toBeTruthy())

  rerender(<GitHubHtml html={enrichmentSection("mermaid", "flowchart LR\n  A --&gt; B")} />)

  await waitFor(() => expect(container.querySelectorAll(".pele-node")).toHaveLength(2))
})
