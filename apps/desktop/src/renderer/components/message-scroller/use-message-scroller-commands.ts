import * as React from "react"

import { getElementScrollTop, getElementViewportTop, getMaxScrollTop } from "./geometry"
import { SCROLL_POSITION_EPSILON } from "./types"
import type { MessageScrollerScrollOptions, MessageScrollerScrollToMessageOptions } from "./types"
import {
  markDefaultScrollPositionApplied,
  type MessageScrollerRefs,
} from "./use-message-scroller-refs"

// Imperative scroll primitives, split from the controller so the move mechanics
// live apart from the policy that decides when to run them. Each command resolves
// a target scrollTop and returns false when the viewport is not mounted yet.
function useMessageScrollerCommands({
  refs,
  commitScrollState,
  scheduleStateCommit,
  scheduleVisibilitySync,
}: {
  refs: MessageScrollerRefs
  commitScrollState: () => void
  scheduleStateCommit: () => void
  scheduleVisibilitySync: () => void
}) {
  const {
    jumpTargetRef,
    autoScrollRef,
    contentRef,
    itemCountRef,
    lastScrollHeightRef,
    lastScrollTopRef,
    messageElementsRef,
    modeRef,
    pendingScrollToMessageRef,
    prependRestoreRef,
    scrollMarginRef,
    viewportRef,
  } = refs

  const scrollToPosition = React.useCallback(
    (
      scrollTop: number,
      {
        behavior = "auto",
      }: {
        behavior?: ScrollBehavior
      } = {},
    ) => {
      const viewport = viewportRef.current

      if (!viewport) {
        return
      }

      const nextScrollTop = Math.max(0, scrollTop)

      if (Math.abs(viewport.scrollTop - nextScrollTop) <= SCROLL_POSITION_EPSILON) {
        viewport.scrollTop = nextScrollTop
        commitScrollState()

        return
      }

      viewport.scrollTo({
        top: nextScrollTop,
        behavior,
      })
      lastScrollHeightRef.current = viewport.scrollHeight
      lastScrollTopRef.current = viewport.scrollTop
      scheduleStateCommit()
    },
    [commitScrollState, scheduleStateCommit],
  )

  const scrollToStart = React.useCallback(
    ({ behavior = "auto" }: MessageScrollerScrollOptions = {}) => {
      if (!viewportRef.current) {
        return false
      }

      jumpTargetRef.current = null
      modeRef.current = "free-scrolling"
      scrollToPosition(0, { behavior })
      scheduleVisibilitySync()

      return true
    },
    [scheduleVisibilitySync, scrollToPosition],
  )

  const scrollToEnd = React.useCallback(
    ({ behavior = "auto" }: MessageScrollerScrollOptions = {}) => {
      const viewport = viewportRef.current

      if (!viewport) {
        return false
      }

      jumpTargetRef.current = null
      modeRef.current = autoScrollRef.current ? "following-bottom" : "free-scrolling"
      scrollToPosition(getMaxScrollTop(viewport), { behavior })
      scheduleVisibilitySync()

      return true
    },
    [scheduleVisibilitySync, scrollToPosition],
  )

  const scrollToElement = React.useCallback(
    (
      element: HTMLElement,
      {
        align = "start",
        scrollMargin = scrollMarginRef.current,
      }: MessageScrollerScrollToMessageOptions = {},
    ) => {
      const content = contentRef.current
      const viewport = viewportRef.current

      if (!content || !viewport || !content.contains(element)) {
        return false
      }

      const scrollTop = getElementScrollTop({
        align,
        content,
        element,
        scrollMargin,
        viewport,
      })

      // Seed the prepend anchor with the jump target so a prepend that lands
      // before this scroll settles still preserves the jumped-to row; once it
      // settles, syncAfterScroll's capturePrependAnchor re-captures it from the
      // first visible row.
      prependRestoreRef.current = {
        element,
        viewportTop: getElementViewportTop(element, viewport),
      }

      modeRef.current = "holding-jump"
      jumpTargetRef.current = { element, align, scrollMargin }

      scrollToPosition(scrollTop)
      scheduleVisibilitySync()

      return true
    },
    [scheduleVisibilitySync, scrollToPosition],
  )

  // Rows that have never rendered sit at an estimated height until they come
  // into view, so a jump past them lands short until they render. Re-placing on
  // each resize keeps the target where the jump put it.
  const reholdJump = React.useCallback(() => {
    const target = jumpTargetRef.current

    if (!target?.element.isConnected || modeRef.current !== "holding-jump") {
      return false
    }

    return scrollToElement(target.element, target)
  }, [scrollToElement])

  // The target row may not be mounted yet (e.g. an async-loaded transcript).
  // When it is missing the request is queued in pendingScrollToMessageRef and
  // flushed later — on registerMessage for that id, or on the next content
  // change. An explicit jump also marks the mount default as applied, so
  // defaultScrollPosition does not override it.
  const scrollToMessage = React.useCallback(
    (messageId: string, options?: MessageScrollerScrollToMessageOptions) => {
      const element = messageElementsRef.current.get(messageId)

      if (!element) {
        if (itemCountRef.current === 0) {
          pendingScrollToMessageRef.current = {
            messageId,
            options,
          }
          markDefaultScrollPositionApplied(refs)

          return true
        }

        return false
      }

      markDefaultScrollPositionApplied(refs)

      if (scrollToElement(element, options)) {
        pendingScrollToMessageRef.current = null

        return true
      }

      pendingScrollToMessageRef.current = {
        messageId,
        options,
      }

      return true
    },
    [scrollToElement],
  )

  const flushPendingScrollToMessage = React.useCallback(() => {
    const pending = pendingScrollToMessageRef.current

    if (!pending) {
      return false
    }

    const element = messageElementsRef.current.get(pending.messageId)

    if (!element) {
      return false
    }

    const handled = scrollToElement(element, pending.options)

    if (!handled) {
      return false
    }

    pendingScrollToMessageRef.current = null
    markDefaultScrollPositionApplied(refs)

    return true
  }, [scrollToElement])

  return {
    flushPendingScrollToMessage,
    reholdJump,
    scrollToEnd,
    scrollToMessage,
    scrollToStart,
  }
}

export { useMessageScrollerCommands }
