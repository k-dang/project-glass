// @vitest-environment happy-dom

import * as React from "react"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test"

import {
  MessageScroller as MessageScrollerPrimitive,
  useHoldScrollPosition,
  useKeepFollowingEnd,
  useMessageScroller,
  useMessageScrollerScrollable,
  useMessageScrollerVisibility,
} from "."

const MessageScrollerProvider = MessageScrollerPrimitive.Provider

const MessageScroller = MessageScrollerPrimitive.Root

const MessageScrollerViewport = MessageScrollerPrimitive.Viewport

const MessageScrollerContent = MessageScrollerPrimitive.Content

const MessageScrollerItem = MessageScrollerPrimitive.Item

const MessageScrollerButton = MessageScrollerPrimitive.Button

type TestMessage = {
  height?: number
  id: string
  scrollAnchor?: boolean
}

type TestScrollerOptions = {
  above?: React.ReactNode
  autoScroll?: React.ComponentProps<typeof MessageScrollerProvider>["autoScroll"]
  messages: TestMessage[]
}

type TestScrollerApi = {
  visibility: ReturnType<typeof useMessageScrollerVisibility>
  commands: ReturnType<typeof useMessageScroller>
  holdPosition: ReturnType<typeof useHoldScrollPosition>
  keepFollowingEnd: ReturnType<typeof useKeepFollowingEnd>
}

type TestScrollerState = ReturnType<typeof useMessageScrollerScrollable>

type RenderedTestScroller = {
  api: () => TestScrollerApi
  button: () => HTMLButtonElement
  container: HTMLDivElement
  content: () => HTMLDivElement
  message: (messageId: string) => HTMLDivElement
  rerender: (
    messages: TestMessage[],
    options?: Partial<Omit<TestScrollerOptions, "messages">>,
  ) => Promise<void>
  root: Root
  scroller: () => HTMLDivElement
  state: () => TestScrollerState
  viewport: () => HTMLDivElement
}

const viewportHeight = 100

let containers: HTMLDivElement[] = []

let originalGetBoundingClientRect: typeof HTMLElement.prototype.getBoundingClientRect

let originalGetComputedStyle: typeof window.getComputedStyle

let originalScrollTo: typeof HTMLElement.prototype.scrollTo

let animationFrameTime = 0

let resizeObservers: TestResizeObserver[] = []

class TestResizeObserver {
  private callback: ResizeObserverCallback
  private elements = new Set<Element>()

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback
    resizeObservers.push(this)
  }

  disconnect() {
    this.elements.clear()
    resizeObservers = resizeObservers.filter((observer) => observer !== this)
  }

  has(element: Element) {
    return this.elements.has(element)
  }

  observe(element: Element) {
    this.elements.add(element)
    window.requestAnimationFrame(() => this.trigger())
  }

  trigger() {
    this.callback([], this)
  }

  unobserve(element: Element) {
    this.elements.delete(element)
  }
}

beforeEach(() => {
  animationFrameTime = 0
  resizeObservers = []
  vi.useFakeTimers()
  ;(
    globalThis as typeof globalThis & {
      IS_REACT_ACT_ENVIRONMENT?: boolean
    }
  ).IS_REACT_ACT_ENVIRONMENT = true

  originalGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect
  originalGetComputedStyle = window.getComputedStyle
  originalScrollTo = HTMLElement.prototype.scrollTo

  window.requestAnimationFrame = (callback) =>
    window.setTimeout(() => {
      animationFrameTime += 16
      callback(animationFrameTime)
    })
  window.cancelAnimationFrame = (handle) => window.clearTimeout(handle)
  window.ResizeObserver = TestResizeObserver
  ;(window as unknown as { IntersectionObserver: unknown }).IntersectionObserver = undefined

  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get() {
      if (this instanceof HTMLElement && this.dataset.testHeight) {
        return Number(this.dataset.testHeight)
      }

      if (this instanceof HTMLElement && this.dataset.testid === "viewport") {
        return viewportHeight
      }

      return 0
    },
  })

  Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
    configurable: true,
    get() {
      if (
        this instanceof HTMLElement &&
        (this.dataset.testid === "viewport" || this.dataset.testid === "content")
      ) {
        return getContentHeight(this)
      }

      return this.clientHeight
    },
  })

  HTMLElement.prototype.scrollTo = function scrollTo(
    optionsOrX?: ScrollToOptions | number,
    y?: number,
  ) {
    const top = typeof optionsOrX === "number" ? y : optionsOrX?.top

    if (typeof top === "number") {
      this.scrollTop = Math.max(0, Math.min(top, this.scrollHeight - this.clientHeight))
    }
  }

  HTMLElement.prototype.getBoundingClientRect = function getBoundingClientRect() {
    if (!(this instanceof HTMLElement)) {
      return originalGetBoundingClientRect.call(this)
    }

    return getTestRect(this)
  }

  window.getComputedStyle = (element: Element) => {
    const style = originalGetComputedStyle(element)

    if (element instanceof HTMLElement && element.dataset.testid === "content") {
      return {
        ...style,
        paddingBlockEnd: "0px",
        paddingBlockStart: "0px",
        paddingBottom: "0px",
        paddingTop: "0px",
      }
    }

    return style
  }
})

afterEach(() => {
  HTMLElement.prototype.getBoundingClientRect = originalGetBoundingClientRect
  HTMLElement.prototype.scrollTo = originalScrollTo
  window.getComputedStyle = originalGetComputedStyle

  containers.forEach((container) => {
    container.remove()
  })
  containers = []

  vi.useRealTimers()
})

describe("MessageScroller", () => {
  it("drops data-pending-scroll when the transcript is empty", async () => {
    const rendered = await renderTestScroller({
      messages: [],
    })

    expect(rendered.viewport().hasAttribute("data-pending-scroll")).toBe(false)
    expect(rendered.scroller().hasAttribute("data-pending-scroll")).toBe(false)
  })

  it("keeps the message being read in place when earlier ones load under a row that stays first", async () => {
    const latest = [
      { id: "message-3", height: 80 },
      { id: "message-4", height: 80 },
    ]

    const rendered = await renderTestScroller({
      above: <button>Show earlier</button>,
      autoScroll: true,
      messages: latest,
    })

    await scrollViewportTo(rendered, 0)
    const reading = rendered.message("message-3")
    expect(reading.getBoundingClientRect().top).toBe(0)

    await rendered.rerender([
      { id: "message-1", height: 80 },
      { id: "message-2", height: 80 },
      ...latest,
    ])

    expect(rendered.message("message-3")).toBe(reading)
    expect(reading.getBoundingClientRect().top).toBe(0)
    expect(rendered.viewport().scrollTop).toBe(160)
  })

  it("follows later appends while resting at the end with autoScroll", async () => {
    const rendered = await renderTestScroller({
      autoScroll: true,
      messages: [
        { id: "message-1", height: 80 },
        { id: "message-2", height: 80 },
        { id: "message-3", height: 80 },
      ],
    })

    expect(rendered.viewport().scrollTop).toBe(140)

    await rendered.rerender(
      [
        { id: "message-1", height: 80 },
        { id: "message-2", height: 80 },
        { id: "message-3", height: 80 },
        { id: "message-4", height: 80 },
      ],
      { autoScroll: true },
    )

    expect(rendered.viewport().scrollTop).toBe(220)
    expect(rendered.state()).toMatchObject({
      start: true,
      end: false,
    })
  })

  it("follows the end before the next frame paints when content above grows", async () => {
    const rendered = await renderTestScroller({
      autoScroll: true,
      messages: [
        { id: "message-1", height: 80 },
        { id: "message-2", height: 80 },
        { id: "message-3", height: 80 },
      ],
    })

    expect(rendered.viewport().scrollTop).toBe(140)

    rendered.message("message-1").dataset.testHeight = "200"

    await triggerResize(rendered.content(), 0)

    expect(rendered.viewport().scrollTop).toBe(260)
  })

  it("follows again once a reader who scrolled up returns to the end", async () => {
    const rendered = await renderTestScroller({
      autoScroll: true,
      messages: [
        { id: "message-1", height: 80 },
        { id: "message-2", height: 160 },
      ],
    })

    await scrollViewportTo(rendered, 50)
    rendered.message("message-2").dataset.testHeight = "180"
    await triggerResize(rendered.content())
    expect(rendered.viewport().scrollTop).toBe(50)

    await scrollViewportTo(rendered, 160)
    rendered.message("message-2").dataset.testHeight = "200"
    await triggerResize(rendered.content())
    expect(rendered.viewport().scrollTop).toBe(180)
  })

  it("applies the default end target after async messages mount", async () => {
    const rendered = await renderTestScroller({
      messages: [],
    })

    expect(rendered.viewport().scrollTop).toBe(0)

    await rendered.rerender([
      { id: "message-1", height: 80 },
      { id: "message-2", height: 80 },
      { id: "message-3", height: 80 },
    ])

    expect(rendered.viewport().scrollTop).toBe(140)
    expect(rendered.state()).toMatchObject({
      start: true,
      end: false,
    })
  })

  it("holds position while content grows in place, until the reader scrolls", async () => {
    const rendered = await renderTestScroller({
      autoScroll: true,
      messages: [
        { id: "message-1", height: 80 },
        { id: "message-2", height: 80 },
        { id: "message-3", height: 80 },
      ],
    })

    expect(rendered.viewport().scrollTop).toBe(140)

    rendered.api().holdPosition()
    rendered.message("message-3").dataset.testHeight = "82"
    await triggerResize(rendered.content())
    rendered.message("message-3").dataset.testHeight = "140"
    await triggerResize(rendered.content())

    expect(rendered.viewport().scrollTop).toBe(140)
    expect(rendered.state().end).toBe(true)

    expect(rendered.viewport().style.overflowAnchor).toBe("none")

    await scrollViewportTo(rendered, 200)
    expect(rendered.viewport().style.overflowAnchor).toBe("")
    rendered.message("message-3").dataset.testHeight = "200"
    await triggerResize(rendered.content())

    expect(rendered.viewport().scrollTop).toBe(260)
  })

  it.each([
    ["follows a new turn after details open at the end", 140, 300],
    ["stays put for a new turn after details open further up", 20, 20],
  ])("%s", async (_, openedAt, scrollTop) => {
    const messages = [
      { id: "message-1", height: 80 },
      { id: "message-2", height: 160, scrollAnchor: true },
    ]

    const rendered = await renderTestScroller({ autoScroll: true, messages })

    await scrollViewportTo(rendered, openedAt)
    rendered.api().holdPosition()
    rendered.message("message-2").dataset.testHeight = "260"
    await triggerResize(rendered.content())
    expect(rendered.viewport().scrollTop).toBe(openedAt)

    await rendered.rerender([
      messages[0]!,
      { id: "message-2", height: 260, scrollAnchor: true },
      { id: "message-3", height: 60, scrollAnchor: true },
    ])

    expect(rendered.viewport().scrollTop).toBe(scrollTop)
  })

  it.each([
    ["follows growing details opened at the end", 140, false, 240],
    ["follows growing details opened while other details hold the viewport", 140, true, 240],
    ["stays put for growing details opened further up", 20, false, 20],
  ])("%s", async (_, openedAt, holding, scrollTop) => {
    const rendered = await renderTestScroller({
      autoScroll: true,
      messages: [
        { id: "message-1", height: 80 },
        { id: "message-2", height: 160, scrollAnchor: true },
      ],
    })

    await scrollViewportTo(rendered, openedAt)

    if (holding) {
      rendered.api().holdPosition()
      rendered.message("message-2").dataset.testHeight = "200"
      await triggerResize(rendered.content())
    }

    expect(rendered.viewport().scrollTop).toBe(openedAt)

    await act(async () => rendered.api().keepFollowingEnd())
    rendered.message("message-2").dataset.testHeight = "260"
    await triggerResize(rendered.content())

    expect(rendered.viewport().scrollTop).toBe(scrollTop)
  })

  it("follows a new turn that replaces the one whose details are open", async () => {
    const rendered = await renderTestScroller({
      autoScroll: true,
      messages: [
        { id: "message-1", height: 20 },
        { id: "message-2", height: 60, scrollAnchor: true },
      ],
    })

    rendered.api().holdPosition()
    await rendered.rerender([
      { id: "message-1", height: 20 },
      { id: "message-3", height: 190, scrollAnchor: true },
    ])

    expect(rendered.viewport().scrollTop).toBe(110)
  })

  it("releases follow-bottom on a bare scroll-away so later appends and resizes do not snap back", async () => {
    const rendered = await renderTestScroller({
      autoScroll: true,
      messages: [
        { id: "message-1", height: 80 },
        { id: "message-2", height: 80 },
        { id: "message-3", height: 80 },
      ],
    })

    expect(rendered.viewport().scrollTop).toBe(140)

    await scrollViewportTo(rendered, 0)

    expect(rendered.viewport().scrollTop).toBe(0)

    await rendered.rerender([
      { id: "message-1", height: 80 },
      { id: "message-2", height: 80 },
      { id: "message-3", height: 80 },
      { id: "message-4", height: 80 },
    ])

    expect(rendered.viewport().scrollTop).toBe(0)

    rendered.message("message-3").dataset.testHeight = "200"
    await triggerResize(rendered.content())

    expect(rendered.viewport().scrollTop).toBe(0)
  })

  it("leaves the reader in place when a new anchor arrives after they scroll away with autoScroll", async () => {
    const rendered = await renderTestScroller({
      autoScroll: true,
      messages: [
        { id: "message-1", height: 80 },
        { id: "message-2", height: 80 },
        { id: "message-3", height: 80 },
      ],
    })

    await scrollViewportTo(rendered, 60)

    await rendered.rerender(
      [
        { id: "message-1", height: 80 },
        { id: "message-2", height: 80 },
        { id: "message-3", height: 80 },
        { id: "message-4", height: 40, scrollAnchor: true },
      ],
      { autoScroll: true },
    )

    expect(rendered.viewport().scrollTop).toBe(60)
    expect(rendered.button().dataset.active).toBe("true")
  })

  it("leaves the reader in place when a new anchor arrives after they jump to an earlier message", async () => {
    const rendered = await renderTestScroller({
      autoScroll: true,
      messages: [
        { id: "message-1", height: 80 },
        { id: "message-2", height: 80 },
        { id: "message-3", height: 80 },
      ],
    })

    await act(async () => {
      rendered.api().commands.scrollToMessage("message-2", { scrollMargin: 16 })
      await flushAnimationFrames()
    })
    const jumpedTo = rendered.viewport().scrollTop

    await rendered.rerender(
      [
        { id: "message-1", height: 80 },
        { id: "message-2", height: 80 },
        { id: "message-3", height: 80 },
        { id: "message-4", height: 40, scrollAnchor: true },
      ],
      { autoScroll: true },
    )

    expect(rendered.viewport().scrollTop).toBe(jumpedTo)
  })

  it("keeps a jump current when the end stops it below the reading line", async () => {
    const rendered = await renderTestScroller({
      messages: [
        { id: "first", height: 200, scrollAnchor: true },
        { id: "reply", height: 20, scrollAnchor: true },
      ],
    })

    await act(async () => {
      rendered.api().commands.scrollToMessage("reply", { scrollMargin: 16 })
      await flushAnimationFrames()
    })

    expect(rendered.viewport().scrollTop).toBe(120)
    expect(rendered.viewport().scrollHeight).toBe(220)
    expect(rendered.api().visibility.currentAnchorId).toBe("reply")

    rendered.api().holdPosition()
    rendered.message("reply").dataset.testHeight = "30"
    await triggerResize(rendered.content())
    expect(rendered.api().visibility.currentAnchorId).toBe("reply")

    await scrollViewportTo(rendered, 20)

    expect(rendered.api().visibility.currentAnchorId).toBe("first")
  })

  it("keeps a jumped-to message in place while the messages above it render at their real height", async () => {
    const rendered = await renderTestScroller({
      autoScroll: true,
      messages: [
        { id: "message-1", height: 80 },
        { id: "message-2", height: 80 },
        { id: "message-3", height: 80 },
        { id: "message-4", height: 80 },
      ],
    })

    await act(async () => {
      rendered.api().commands.scrollToMessage("message-3", { scrollMargin: 16 })
      await flushAnimationFrames()
    })
    rendered.message("message-2").dataset.testHeight = "200"
    await triggerResize(rendered.content())

    expect(rendered.message("message-3").getBoundingClientRect().top).toBe(16)
  })

  it("lets the reader drag away from a jumped-to message", async () => {
    const rendered = await renderTestScroller({
      autoScroll: true,
      messages: [
        { id: "message-1", height: 80 },
        { id: "message-2", height: 80 },
        { id: "message-3", height: 80 },
        { id: "message-4", height: 80 },
      ],
    })

    await act(async () => {
      rendered.api().commands.scrollToMessage("message-3", { scrollMargin: 16 })
      await flushAnimationFrames()
    })
    await scrollViewportTo(rendered, 20)
    rendered.message("message-2").dataset.testHeight = "200"
    await triggerResize(rendered.content())

    expect(rendered.viewport().scrollTop).toBe(20)
  })

  it("follows a new turn when the reader jumped to a message at the end", async () => {
    const messages = [
      { id: "message-1", height: 80 },
      { id: "message-2", height: 80 },
      { id: "message-3", height: 80 },
    ]

    const rendered = await renderTestScroller({ autoScroll: true, messages })

    await act(async () => {
      rendered.api().commands.scrollToMessage("message-3")
      await flushAnimationFrames()
    })

    await rendered.rerender([...messages, { id: "message-4", height: 40, scrollAnchor: true }])

    expect(rendered.viewport().scrollTop).toBe(180)

    rendered.message("message-4").dataset.testHeight = "90"
    await triggerResize(rendered.content())

    expect(rendered.viewport().scrollTop).toBe(230)
  })

  it("lets the reader move up a little right after the reply grows", async () => {
    const rendered = await renderTestScroller({
      autoScroll: true,
      messages: [
        { id: "message-1", height: 80 },
        { id: "message-2", height: 160 },
      ],
    })

    rendered.message("message-2").dataset.testHeight = "180"
    await triggerResize(rendered.content(), 0)
    expect(rendered.viewport().scrollTop).toBe(160)

    await scrollViewportTo(rendered, 155)
    rendered.message("message-2").dataset.testHeight = "200"
    await triggerResize(rendered.content())

    expect(rendered.viewport().scrollTop).toBe(155)
  })

  it("keeps following when the browser moves the viewport up for content that changed height", async () => {
    const rendered = await renderTestScroller({
      autoScroll: true,
      messages: [
        { id: "message-1", height: 80 },
        { id: "message-2", height: 160 },
      ],
    })

    expect(rendered.viewport().scrollTop).toBe(140)

    rendered.message("message-1").dataset.testHeight = "50"
    rendered.message("message-2").dataset.testHeight = "220"
    await scrollViewportTo(rendered, 110)
    await triggerResize(rendered.content())

    expect(rendered.viewport().scrollTop).toBe(170)
  })

  it("keeps following when a state commit sees growth before the resize handler", async () => {
    const rendered = await renderTestScroller({
      autoScroll: true,
      messages: [
        { id: "message-1", height: 80 },
        { id: "message-2", height: 80 },
        { id: "message-3", height: 80 },
      ],
    })

    expect(rendered.viewport().scrollTop).toBe(140)

    // A large streamed chunk grows the content past the live edge, and a
    // scroll event commits state before the resize handler has
    // caught follow-output up. The reader did not move, so the commit must not
    // release follow-bottom, and the gap it observed must not be published —
    // that would strobe the scroll button once per chunk.
    rendered.message("message-3").dataset.testHeight = "160"
    await act(async () => {
      rendered.viewport().dispatchEvent(new Event("scroll", { bubbles: true }))
    })

    expect(rendered.state().end).toBe(false)
    expect(rendered.button().dataset.active).toBe("false")

    await triggerResize(rendered.content())

    expect(rendered.viewport().scrollTop).toBe(220)
    expect(rendered.state().end).toBe(false)
  })
})

async function renderTestScroller(options: TestScrollerOptions) {
  const container = document.createElement("div")
  const root = createRoot(container)
  const apiRef = React.createRef<TestScrollerApi>()
  const stateRef = React.createRef<TestScrollerState>()
  let currentOptions = options

  containers.push(container)
  document.body.appendChild(container)

  await act(async () => {
    root.render(<TestScroller {...currentOptions} apiRef={apiRef} stateRef={stateRef} />)
  })
  await act(async () => {
    await flushAnimationFrames()
  })

  return {
    api: () => {
      if (!apiRef.current) {
        throw new Error("MessageScroller API was not captured.")
      }

      return apiRef.current
    },
    button: () => container.querySelector<HTMLButtonElement>("[data-testid=button]")!,
    container,
    content: () => container.querySelector<HTMLDivElement>("[data-testid=content]")!,
    message: (messageId) =>
      container.querySelector<HTMLDivElement>(`[data-message-id="${messageId}"]`)!,
    rerender: async (messages, nextOptions = {}) => {
      currentOptions = {
        ...currentOptions,
        ...nextOptions,
        messages,
      }

      await act(async () => {
        root.render(<TestScroller {...currentOptions} apiRef={apiRef} stateRef={stateRef} />)
      })
      await act(async () => {
        await flushAnimationFrames()
      })
    },
    root,
    scroller: () => container.querySelector<HTMLDivElement>("[data-testid=scroller]")!,
    state: () => {
      if (!stateRef.current) {
        throw new Error("MessageScroller state was not captured.")
      }

      return stateRef.current
    },
    viewport: () => container.querySelector<HTMLDivElement>("[data-testid=viewport]")!,
  } satisfies RenderedTestScroller
}

async function scrollViewportTo(rendered: RenderedTestScroller, scrollTop: number) {
  await act(async () => {
    rendered.viewport().scrollTop = scrollTop
    rendered.viewport().dispatchEvent(new Event("scroll", { bubbles: true }))
    await flushAnimationFrames()
  })
}

async function triggerResize(element: Element, frames?: number) {
  await act(async () => {
    resizeObservers.forEach((observer) => {
      if (observer.has(element)) {
        observer.trigger()
      }
    })
    await flushAnimationFrames(frames)
  })
}

function TestScroller({
  above,
  apiRef,
  autoScroll,
  messages,
  stateRef,
}: TestScrollerOptions & {
  apiRef: React.RefObject<TestScrollerApi | null>
  stateRef: React.RefObject<TestScrollerState | null>
}) {
  return (
    <MessageScrollerProvider autoScroll={autoScroll}>
      <MessageScroller data-testid="scroller">
        <MessageScrollerViewport data-testid="viewport">
          <MessageScrollerContent data-testid="content">
            {above}
            {messages.map((message) => (
              <MessageScrollerItem
                key={message.id}
                data-testid="message"
                data-test-height={message.height ?? 40}
                messageId={message.id}
                scrollAnchor={message.scrollAnchor}
              >
                {message.id}
              </MessageScrollerItem>
            ))}
          </MessageScrollerContent>
        </MessageScrollerViewport>
        <MessageScrollerButton data-testid="button">Scroll</MessageScrollerButton>
        <MessageScrollerApiProbe apiRef={apiRef} />
        <MessageScrollerStateProbe stateRef={stateRef} />
      </MessageScroller>
    </MessageScrollerProvider>
  )
}

function MessageScrollerApiProbe({ apiRef }: { apiRef: React.RefObject<TestScrollerApi | null> }) {
  apiRef.current = {
    commands: useMessageScroller(),
    holdPosition: useHoldScrollPosition(),
    keepFollowingEnd: useKeepFollowingEnd(),
    visibility: useMessageScrollerVisibility(),
  }

  return null
}

function MessageScrollerStateProbe({
  stateRef,
}: {
  stateRef: React.RefObject<TestScrollerState | null>
}) {
  stateRef.current = useMessageScrollerScrollable()

  return null
}

async function flushAnimationFrames(count = 4) {
  for (let index = 0; index < count; index++) {
    await vi.advanceTimersByTimeAsync(20)
  }
}

function getContentHeight(element: HTMLElement) {
  const content =
    element.dataset.testid === "content"
      ? element
      : element.querySelector<HTMLElement>("[data-testid=content]")

  if (!content) {
    return 0
  }

  return getMessageElements(content).reduce(
    (height, message) => height + getElementHeight(message),
    0,
  )
}

function getTestRect(element: HTMLElement) {
  const viewport =
    element.dataset.testid === "viewport"
      ? element
      : element
          .closest("[data-testid=scroller]")
          ?.querySelector<HTMLElement>("[data-testid=viewport]")

  if (element.dataset.testid === "viewport") {
    return createRect(0, element.clientHeight)
  }

  if (!viewport) {
    return createRect(0, 0)
  }

  if (element.dataset.testid === "content") {
    const top = -viewport.scrollTop

    return createRect(top, getContentHeight(element))
  }

  if (element.dataset.testid === "message") {
    const content = element.parentElement as HTMLElement
    const top = getElementOffset(content, element) - viewport.scrollTop

    return createRect(top, getElementHeight(element))
  }

  return createRect(0, 0)
}

function getElementOffset(content: HTMLElement, element: HTMLElement) {
  let offset = 0

  for (const message of getMessageElements(content)) {
    if (message === element) {
      return offset
    }

    offset += getElementHeight(message)
  }

  return offset
}

function getMessageElements(content: HTMLElement) {
  return Array.from(content.children).filter(
    (child): child is HTMLElement =>
      child instanceof HTMLElement && child.dataset.testid === "message",
  )
}

function getElementHeight(element: HTMLElement) {
  return Number(element.dataset.testHeight ?? 0)
}

function createRect(top: number, height: number) {
  return {
    bottom: top + height,
    height,
    left: 0,
    right: 0,
    top,
    width: 0,
    x: 0,
    y: top,
    toJSON() {
      return {}
    },
  } as DOMRect
}
