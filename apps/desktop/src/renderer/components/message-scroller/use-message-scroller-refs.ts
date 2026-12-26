import * as React from "react"

import {
  areScrollStatesEqual,
  createExternalStore,
  createMessageScrollerVisibilityStore,
} from "./stores"
import { EMPTY_MESSAGE_SCROLLER_SCROLLABLE } from "./types"
import type {
  MessageScrollerDefaultScrollPosition,
  MessageScrollerScrollAlign,
  MessageScrollerMode,
  MessageScrollerScrollable,
  MessageScrollerScrollToMessageOptions,
  MessageScrollerStore,
  MessageScrollerVisibilityStore,
} from "./types"

type JumpTarget = {
  element: HTMLElement
  align: MessageScrollerScrollAlign
  scrollMargin: number
}

// Shared mutable ref bag for one MessageScroller, closed over by both the
// controller and the commands so writes are visible across them without prop
// threading. stateStore and visibilityStore fan out via useSyncExternalStore.
type MessageScrollerRefs = {
  autoScrollRef: React.RefObject<boolean>
  jumpTargetRef: React.RefObject<JumpTarget | null>
  contentRef: React.RefObject<HTMLDivElement | null>
  defaultScrollPositionAppliedRef: React.RefObject<boolean>
  firstMessageRef: React.RefObject<HTMLElement | null>
  itemCountRef: React.RefObject<number>
  lastTurnRef: React.RefObject<HTMLElement | null>
  lastScrollHeightRef: React.RefObject<number>
  lastScrollTopRef: React.RefObject<number>
  messageElementsRef: React.RefObject<Map<string, HTMLElement>>
  modeRef: React.RefObject<MessageScrollerMode>
  pendingScrollFrameRef: React.RefObject<number | null>
  pendingScrollToMessageRef: React.RefObject<{
    messageId: string
    options?: MessageScrollerScrollToMessageOptions | undefined
  } | null>
  prependRestoreRef: React.RefObject<{
    element: HTMLElement
    viewportTop: number
  } | null>
  preserveScrollOnPrependRef: React.RefObject<boolean>
  pendingDefaultScrollStore: MessageScrollerStore<boolean>
  rootRef: React.RefObject<HTMLDivElement | null>
  scrollEdgeThresholdRef: React.RefObject<number>
  scrollMarginRef: React.RefObject<number>
  stateFrameRef: React.RefObject<number | null>
  stateStore: MessageScrollerStore<MessageScrollerScrollable>
  viewportRef: React.RefObject<HTMLDivElement | null>
  visibilityFrameRef: React.RefObject<number | null>
  visibilityObserverRef: React.RefObject<IntersectionObserver | null>
  visibilityStore: MessageScrollerVisibilityStore
  visibleMessageIdsRef: React.RefObject<Set<string>>
}

// Builds the per-instance ref bag: the two external stores constructed once, and
// the latest prop values mirrored onto refs each render so callbacks stay stable.
function useMessageScrollerRefs({
  autoScroll,
  defaultScrollPosition,
  scrollEdgeThreshold,
  scrollMargin,
}: {
  autoScroll: boolean
  defaultScrollPosition: MessageScrollerDefaultScrollPosition
  scrollEdgeThreshold: number
  scrollMargin: number
}): MessageScrollerRefs {
  const autoScrollRef = React.useRef(autoScroll)
  const contentRef = React.useRef<HTMLDivElement | null>(null)
  const defaultScrollPositionAppliedRef = React.useRef(false)
  const scrollEdgeThresholdRef = React.useRef(scrollEdgeThreshold)
  const itemCountRef = React.useRef(0)
  const firstMessageRef = React.useRef<HTMLElement | null>(null)
  const lastTurnRef = React.useRef<HTMLElement | null>(null)
  // The scroll geometry last committed or scrolled to, so follow-release can
  // tell a reader scrolling up from content growing or shrinking.
  const lastScrollHeightRef = React.useRef(0)
  const lastScrollTopRef = React.useRef(0)

  const modeRef = React.useRef<MessageScrollerMode>(
    autoScroll ? "following-bottom" : "free-scrolling",
  )

  const messageElementsRef = React.useRef(new Map<string, HTMLElement>())

  const pendingScrollToMessageRef = React.useRef<{
    messageId: string
    options?: MessageScrollerScrollToMessageOptions | undefined
  } | null>(null)

  // The row to hold steady on the next prepend: the first visible row, or a jump
  // target seeded by scrollToElement. restorePrependedAnchor reads only this.
  const prependRestoreRef = React.useRef<{
    element: HTMLElement
    viewportTop: number
  } | null>(null)

  const jumpTargetRef = React.useRef<JumpTarget | null>(null)
  const preserveScrollOnPrependRef = React.useRef(true)
  const rootRef = React.useRef<HTMLDivElement | null>(null)
  const scrollMarginRef = React.useRef(scrollMargin)
  const pendingScrollFrameRef = React.useRef<number | null>(null)
  const stateFrameRef = React.useRef<number | null>(null)
  const pendingDefaultScrollStoreRef = React.useRef<MessageScrollerStore<boolean> | null>(null)
  const stateStoreRef = React.useRef<MessageScrollerStore<MessageScrollerScrollable> | null>(null)
  const viewportRef = React.useRef<HTMLDivElement | null>(null)
  const visibilityFrameRef = React.useRef<number | null>(null)
  const visibilityObserverRef = React.useRef<IntersectionObserver | null>(null)
  const visibilityStoreRef = React.useRef<MessageScrollerVisibilityStore | null>(null)
  const visibleMessageIdsRef = React.useRef(new Set<string>())

  if (pendingDefaultScrollStoreRef.current === null) {
    pendingDefaultScrollStoreRef.current = createExternalStore(
      defaultScrollPosition === "end",
      (current, next) => current === next,
    )
  }

  if (stateStoreRef.current === null) {
    stateStoreRef.current = createExternalStore(
      EMPTY_MESSAGE_SCROLLER_SCROLLABLE,
      areScrollStatesEqual,
    )
  }

  if (visibilityStoreRef.current === null) {
    visibilityStoreRef.current = createMessageScrollerVisibilityStore()
  }

  // Track the latest prop values on every render so callbacks read fresh values
  // without being recreated (the useLatest pattern).
  autoScrollRef.current = autoScroll
  scrollEdgeThresholdRef.current = scrollEdgeThreshold
  scrollMarginRef.current = scrollMargin

  return {
    autoScrollRef,
    jumpTargetRef,
    contentRef,
    defaultScrollPositionAppliedRef,
    firstMessageRef,
    itemCountRef,
    lastTurnRef,
    lastScrollHeightRef,
    lastScrollTopRef,
    messageElementsRef,
    modeRef,
    pendingScrollFrameRef,
    pendingScrollToMessageRef,
    prependRestoreRef,
    preserveScrollOnPrependRef,
    pendingDefaultScrollStore: pendingDefaultScrollStoreRef.current,
    rootRef,
    scrollEdgeThresholdRef,
    scrollMarginRef,
    stateFrameRef,
    stateStore: stateStoreRef.current,
    viewportRef,
    visibilityFrameRef,
    visibilityObserverRef,
    visibilityStore: visibilityStoreRef.current,
    visibleMessageIdsRef,
  }
}

function clearPendingDefaultScroll(refs: MessageScrollerRefs) {
  refs.pendingDefaultScrollStore.setSnapshot(false)
}

function markDefaultScrollPositionApplied(refs: MessageScrollerRefs) {
  refs.defaultScrollPositionAppliedRef.current = true
  clearPendingDefaultScroll(refs)
}

export { clearPendingDefaultScroll, markDefaultScrollPositionApplied, useMessageScrollerRefs }

export type { MessageScrollerRefs }
