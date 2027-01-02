import * as React from "react"

import type { PartProps } from "@ui-sdk/react/primitive"

// Default scrollEdgeThreshold. Sub-pixel tolerance so edge detection does not
// flicker across engines that round scrollTop differently.
const DEFAULT_SCROLL_EDGE_THRESHOLD = 8

// Default scrollMargin for scrollToMessage and programmatic targets.
const DEFAULT_SCROLL_MARGIN = 0

// Two fractional scrollTop values within this range are treated as equal, to
// absorb zoom and HiDPI rounding drift.
const SCROLL_POSITION_EPSILON = 0.5

// Internal scroll mode. Derived from intent and commands; decides how the
// viewport reacts to content and resize.
type MessageScrollerMode =
  | "following-bottom" // autoScroll on, pinned to the latest message.
  | "free-scrolling" // reader scrolled away; position left alone (prepends still preserved).
  | "holding-jump" // an instant jump holds its target in place while the rows around it render, until the reader scrolls.
  | "holding-position"

// Where a saved transcript opens on the first non-empty render.
type MessageScrollerDefaultScrollPosition = "start" | "end"

// Which transcript edge MessageScrollerButton scrolls toward.
type MessageScrollerButtonDirection = "start" | "end"

// Viewport alignment for scrollToMessage and programmatic jumps.
type MessageScrollerScrollAlign = "start" | "center" | "end" | "nearest"

// Options for scrollToEnd and scrollToStart.
type MessageScrollerScrollOptions = {
  // Native scroll behavior.
  behavior?: ScrollBehavior
}

// Options for scrollToMessage.
type MessageScrollerScrollToMessageOptions = {
  // Viewport edge or center to align the target to.
  align?: MessageScrollerScrollAlign
  // Margin on the aligned edge, in pixels. Defaults to the provider scrollMargin.
  scrollMargin?: number
}

// Scroll snapshot from useMessageScrollerScrollable: which edges the viewport can
// still scroll toward.
type MessageScrollerScrollable = {
  // The viewport can scroll toward the start (content is hidden above).
  start: boolean
  // The viewport can scroll toward the end (content is hidden below).
  end: boolean
}

// Visibility snapshot from useMessageScrollerVisibility.
type MessageScrollerVisibilityState = {
  // The anchored turn the reader is in, or null. Stays set after the anchor
  // scrolls above the viewport.
  currentAnchorId: string | null
  // messageId values intersecting the viewport, in document order.
  visibleMessageIds: string[]
}

// Headless provider for a chat transcript scroller. Owns scroll behavior and
// state; renders no DOM.
type MessageScrollerProviderProps = {
  children?: React.ReactNode | undefined
  // Follow new content at the bottom while the viewport is already at the end.
  autoScroll?: boolean | undefined
  // Opening position on the first non-empty render, applied once.
  defaultScrollPosition?: MessageScrollerDefaultScrollPosition | undefined
  // Distance from an edge that still counts as at-top/at-bottom. Defaults to 8.
  scrollEdgeThreshold?: number | undefined
  // Default margin on the aligned edge for commands and visibility. Defaults to 0.
  scrollMargin?: number | undefined
}

// Frame container for a chat transcript scroller. Must render inside a
// MessageScrollerProvider.
type MessageScrollerProps = React.ComponentProps<"div">

// Scrollable viewport. Owns native scroll events and prepend preservation.
type MessageScrollerViewportProps = React.ComponentProps<"div"> & {
  // Keep the first visible messageId row stable on prepend. Defaults to true.
  preserveScrollOnPrepend?: boolean | undefined
}

// Transcript row container. Every direct child should be a MessageScrollerItem.
type MessageScrollerContentProps = React.ComponentProps<"div">

// One transcript row: a message, marker, typing row, separator, or load-more row.
type MessageScrollerItemProps = React.ComponentProps<"div"> & {
  // Stable row id for scrollToMessage, visibility, and prepend preservation.
  messageId?: string | undefined
  // Marks a turn boundary for newly appended turns and visibility.
  scrollAnchor?: boolean | undefined
}

// State passed to MessageScrollerButton's render prop.
type MessageScrollerButtonRenderState = {
  // Whether overflow exists toward this button's direction.
  active: boolean
  direction: MessageScrollerButtonDirection
}

// Scroll control for the start or end of the transcript.
type MessageScrollerButtonProps = PartProps<"button", MessageScrollerButtonRenderState> & {
  // Native scroll behavior when clicked. Defaults to "smooth".
  behavior?: ScrollBehavior
  // Transcript edge to scroll toward. Defaults to "end".
  direction?: MessageScrollerButtonDirection
}

// Minimal external store backing useMessageScrollerScrollable, consumed via
// useSyncExternalStore.
type MessageScrollerStore<T> = {
  getSnapshot: () => T
  setSnapshot: (nextSnapshot: T) => void
  subscribe: (listener: () => void) => () => void
}

// External store backing useMessageScrollerVisibility. Adds reference-counting so
// tracking stays lazy.
type MessageScrollerVisibilityStore = {
  getSnapshot: () => MessageScrollerVisibilityState
  hasListeners: () => boolean
  setSnapshot: (nextSnapshot: MessageScrollerVisibilityState) => void
  subscribe: (
    listener: () => void,
    onFirstSubscribe: () => void,
    onLastUnsubscribe: () => void,
  ) => () => void
}

// Registers (or, with removedElement, unregisters) a MessageScrollerItem node by
// messageId.
type MessageScrollerRegisterMessage = (
  messageId: string,
  element: HTMLElement | null,
  removedElement?: HTMLElement | null,
) => void

// Internal context wiring the parts together. Not part of the public API.
type MessageScrollerContextValue = {
  handleContentChange: () => void
  handleResize: () => void
  holdPosition: () => void
  keepFollowingEnd: () => void
  observeVisibility: () => void
  preserveScrollOnPrependRef: React.RefObject<boolean>
  scrollToEnd: (options?: MessageScrollerScrollOptions) => boolean
  scrollToMessage: (messageId: string, options?: MessageScrollerScrollToMessageOptions) => boolean
  scrollToStart: (options?: MessageScrollerScrollOptions) => boolean
  setContentElement: (element: HTMLDivElement | null) => void
  setRootElement: (element: HTMLDivElement | null) => void
  setViewportElement: (element: HTMLDivElement | null) => void
  pendingDefaultScrollStore: MessageScrollerStore<boolean>
  stateStore: MessageScrollerStore<MessageScrollerScrollable>
  syncAfterScroll: () => void
  unobserveVisibility: () => void
  viewportRef: React.RefObject<HTMLDivElement | null>
  visibilityStore: MessageScrollerVisibilityStore
}

// Initial MessageScrollerScrollable before measurement. Stable reference for the
// server and first-render snapshot.
const EMPTY_MESSAGE_SCROLLER_SCROLLABLE: MessageScrollerScrollable = {
  start: false,
  end: false,
}

// Shared empty array so empty visibility snapshots stay referentially stable.
const EMPTY_VISIBLE_MESSAGE_IDS: string[] = []

// Initial MessageScrollerVisibilityState. Nothing tracked, no current anchor.
const EMPTY_MESSAGE_SCROLLER_VISIBILITY_STATE: MessageScrollerVisibilityState = {
  currentAnchorId: null,
  visibleMessageIds: EMPTY_VISIBLE_MESSAGE_IDS,
}

export {
  DEFAULT_SCROLL_EDGE_THRESHOLD,
  DEFAULT_SCROLL_MARGIN,
  EMPTY_MESSAGE_SCROLLER_SCROLLABLE,
  EMPTY_MESSAGE_SCROLLER_VISIBILITY_STATE,
  EMPTY_VISIBLE_MESSAGE_IDS,
  SCROLL_POSITION_EPSILON,
}

export type {
  MessageScrollerButtonDirection,
  MessageScrollerButtonProps,
  MessageScrollerButtonRenderState,
  MessageScrollerContentProps,
  MessageScrollerContextValue,
  MessageScrollerDefaultScrollPosition,
  MessageScrollerItemProps,
  MessageScrollerMode,
  MessageScrollerProps,
  MessageScrollerProviderProps,
  MessageScrollerRegisterMessage,
  MessageScrollerScrollAlign,
  MessageScrollerScrollOptions,
  MessageScrollerScrollToMessageOptions,
  MessageScrollerScrollable,
  MessageScrollerStore,
  MessageScrollerViewportProps,
  MessageScrollerVisibilityState,
  MessageScrollerVisibilityStore,
}
