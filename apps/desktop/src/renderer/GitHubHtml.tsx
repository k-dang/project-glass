import { cn } from "cn"
import DOMPurify from "dompurify"
import { type KeyboardEvent, type MouseEvent, useLayoutEffect, useState } from "react"
import { createPortal } from "react-dom"
import { createImageViewer, ImageViewer, type PreviewImage } from "./ImageViewer"
import { MermaidDiagram } from "./MermaidDiagram"

function imagePreviewSource(image: HTMLImageElement): string | null {
  const href = image.closest("a")?.href

  if (!href) return image.src
  const url = URL.parse(href)

  if (!url) return null

  if (url.hostname === "github.com" && /^\/[^/]+\/[^/]+\/(?:blob|tree)(?:\/|$)/.test(url.pathname))
    return null

  if (
    href === image.src ||
    /\.(avif|gif|jpe?g|png|svg|webp)$/i.test(url.pathname) ||
    (url.hostname === "github.com" && url.pathname.startsWith("/user-attachments/assets/"))
  )
    return href

  return null
}

const SIGNED_MEDIA = "https://private-user-images.githubusercontent.com/"

const signedElements = (root: ParentNode) =>
  root.querySelectorAll(`[href^="${SIGNED_MEDIA}"], [src^="${SIGNED_MEDIA}"]`)

const withoutSignatures = (html: string) =>
  html.replace(
    /(https:\/\/private-user-images\.githubusercontent\.com\/[^\s"<>?]*)\?[^\s"<>]*/g,
    "$1",
  )

function prepareHtml(source: string) {
  const inertDocument = document.implementation.createHTMLDocument()
  const container = inertDocument.createElement("div")
  container.append(
    DOMPurify.sanitize(source, {
      RETURN_DOM_FRAGMENT: true,
    }),
  )

  for (const element of container.querySelectorAll("[data-image-preview], [data-mermaid]")) {
    element.removeAttribute("data-image-preview")
    element.removeAttribute("data-mermaid")
  }

  const diagrams: string[] = []

  for (const section of container.querySelectorAll("section.render-needs-enrichment")) {
    const code = section.querySelector("pre")

    if (!code) continue

    if (section.getAttribute("data-type") !== "mermaid") {
      section.replaceWith(code)
      continue
    }

    const placeholder = document.createElement("div")
    placeholder.dataset.mermaid = String(diagrams.length)
    section.replaceWith(placeholder)
    diagrams.push(code.textContent)
  }

  const images: PreviewImage[] = []

  for (const image of container.querySelectorAll("img")) {
    if (!image.getAttribute("src")) continue
    const src = imagePreviewSource(image)

    if (src === null) continue
    const link = image.closest("a")

    const name = image.alt.trim() || `Image ${images.length + 1}`
    const target = link ?? image
    target.dataset.imagePreview = String(images.length)
    target.setAttribute("role", "button")
    target.setAttribute("tabindex", "0")
    target.setAttribute("aria-haspopup", "dialog")
    target.setAttribute("aria-label", `Preview ${name}`)
    images.push({ src, name })
  }

  const html = container.innerHTML

  const key = JSON.stringify([withoutSignatures(html), diagrams])

  return { html, key, images, diagrams }
}

const failedToLoad = (element: Element) =>
  (element instanceof HTMLImageElement && element.complete && element.naturalWidth === 0) ||
  (element instanceof HTMLVideoElement && element.error !== null)

function renewSignatures(root: HTMLElement, html: string) {
  const template = document.createElement("template")
  template.innerHTML = html
  const renewed = signedElements(template.content)

  for (const [index, element] of signedElements(root).entries()) {
    const next = renewed[index]

    if (next === undefined) continue

    const href = next.getAttribute("href")
    const src = next.getAttribute("src")

    if (href !== null) element.setAttribute("href", href)

    if (src !== null && failedToLoad(element)) element.setAttribute("src", src)
  }
}

export function GitHubHtml(props: { html: string; className?: string }) {
  const content = prepareHtml(props.html)

  return <HtmlContent key={content.key} content={content} className={props.className} />
}

function HtmlContent(props: {
  content: ReturnType<typeof prepareHtml>
  className: string | undefined
}) {
  const [viewer] = useState(createImageViewer)
  const [root, setRoot] = useState<HTMLDivElement | null>(null)
  const { html } = props.content
  const [shownHtml] = useState(html)

  useLayoutEffect(() => {
    if (root !== null && html !== shownHtml) renewSignatures(root, html)
  }, [root, html, shownHtml])

  const openImage = (event: MouseEvent<HTMLDivElement> | KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey)
      return

    if (!(event.target instanceof Element)) return
    const opener = event.target.closest<HTMLElement>("[data-image-preview]")

    if (!opener) return
    const index = Number(opener.dataset.imagePreview)

    event.preventDefault()
    event.stopPropagation()
    void viewer.open({ payload: { images: props.content.images, index } })
  }

  return (
    <>
      {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- Delegated image controls. */}
      <div
        ref={setRoot}
        className={cn("markdown-body", props.className)}
        dangerouslySetInnerHTML={{ __html: shownHtml }}
        onClick={openImage}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") openImage(event)
        }}
      />
      {root &&
        props.content.diagrams.map((source, index) => {
          const target = root.querySelector(`[data-mermaid="${index}"]`)

          return target && createPortal(<GitHubMermaid source={source} />, target, index)
        })}
      <ImageViewer controller={viewer} />
    </>
  )
}

function GitHubMermaid(props: { source: string }) {
  const [invalid, setInvalid] = useState(false)
  const onInvalid = () => setInvalid(true)

  return invalid ? (
    <pre lang="mermaid">{props.source}</pre>
  ) : (
    <MermaidDiagram source={props.source} onInvalid={onInvalid} />
  )
}

export function DescriptionBody(props: { html: string }) {
  if (props.html.trim() === "")
    return <p className="text-sm text-muted-foreground italic">No description provided.</p>

  return <GitHubHtml html={props.html} />
}
