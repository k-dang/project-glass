import * as React from "react"

import {
  getElementViewportTop,
  getFirstVisibleMessageItem,
  getMaxScrollTop,
  getMessageScrollerItems,
  getMessageScrollerScrollable,
  getMessageScrollerVisibilityState,
} from "./geometry"
import {
  DEFAULT_SCROLL_EDGE_THRESHOLD,
  DEFAULT_SCROLL_MARGIN,
  EMPTY_MESSAGE_SCROLLER_VISIBILITY_STATE,
  SCROLL_POSITION_EPSILON,
} from "./types"
import type {
  MessageScrollerContextValue,
  MessageScrollerProviderProps,
  MessageScrollerRegisterMessage,
  MessageScrollerScrollable,
} from "./types"
import { useMessageScrollerCommands } from "./use-message-scroller-commands"
import {
  clearPendingDefaultScroll,
  markDefaultScrollPositionApplied,
  useMessageScrollerRefs,
} from "./use-message-scroller-refs"

// Builds a ref callback that stores the node and runs onMount once it attaches.
function useElementRef(elementRef: React.RefObject<HTMLDivElement | null>, onMount: () => void) {
  return React.useCallback(
    (element: HTMLDivElement | null) => {
      elementRef.current = element

      if (element) {
        onMount()
      }
    },
    [elementRef, onMount],
  )
}

// Orchestrator hook. Decides when to scroll and delegates the moves to
// useMessageScrollerCommands; state and visibility commits are coalesced on a
// requestAnimationFrame and torn down on cleanup for StrictMode safety.
function useMessageScrollerController({
  autoScroll = false,
  defaultScrollPosition = "end",
  scrollEdgeThreshold = DEFAULT_SCROLL_EDGE_THRESHOLD,
  scrollMargin = DEFAULT_SCROLL_MARGIN,
}: MessageScrollerProviderProps) {
  const refs = useMessageScrollerRefs({
    autoScroll,
    defaultScrollPosition,
    scrollEdgeThreshold,
    scrollMargin,
  })

  const {
    jumpTargetRef,
    autoScrollRef,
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
    pendingDefaultScrollStore,
    rootRef,
    scrollEdgeThresholdRef,
    scrollMarginRef,
    stateFrameRef,
    stateStore,
    viewportRef,
    visibilityFrameRef,
    visibilityObserverRef,
    visibilityStore,
    visibleMessageIdsRef,
  } = refs

  const previousDefaultScrollPositionRef = React.useRef(defaultScrollPosition)

  if (previousDefaultScrollPositionRef.current !== defaultScrollPosition) {
    previousDefaultScrollPositionRef.current = defaultScrollPosition
    defaultScrollPositionAppliedRef.current = false
    // The pending-scroll hold is mount-only. A live prop change re-applies the
    // opening position in layout; it does not hide the viewport again.
  }

  const writeStateAttributes = React.useCallback((state: MessageScrollerScrollable) => {
    const root = rootRef.current
    const viewport = viewportRef.current
    const scrollable = [state.start && "start", state.end && "end"].filter(Boolean).join(" ")

    for (const element of [root, viewport]) {
      if (!element) {
        continue
      }

      if (scrollable) {
        element.setAttribute("data-scrollable", scrollable)
      } else {
        element.removeAttribute("data-scrollable")
      }
    }
  }, [])

  // Owns the one follow-bottom transition: arm at the end, release when the
  // reader scrolls up.
  const reconcileFollowMode = React.useCallback(() => {
    const viewport = viewportRef.current

    if (!viewport) {
      return
    }

    const { scrollHeight, scrollTop } = viewport
    const atEnd = getMaxScrollTop(viewport) - scrollTop <= 1

    const readerScrolledUp =
      !atEnd &&
      scrollTop < lastScrollTopRef.current - SCROLL_POSITION_EPSILON &&
      scrollHeight === lastScrollHeightRef.current

    if (Math.abs(scrollTop - lastScrollTopRef.current) > SCROLL_POSITION_EPSILON) {
      jumpTargetRef.current = null

      if (modeRef.current === "holding-position" || modeRef.current === "holding-jump") {
        modeRef.current = "free-scrolling"
      }
    }

    lastScrollHeightRef.current = scrollHeight
    lastScrollTopRef.current = scrollTop

    if (autoScrollRef.current && atEnd && modeRef.current === "free-scrolling") {
      modeRef.current = "following-bottom"
    } else if (modeRef.current === "following-bottom" && readerScrolledUp) {
      modeRef.current = "free-scrolling"
    }

    if (modeRef.current !== "holding-position") {
      viewport.style.overflowAnchor = ""
    }
  }, [])

  const commitScrollState = React.useCallback(() => {
    const nextState = getMessageScrollerScrollable({
      scrollEdgeThreshold: scrollEdgeThresholdRef.current,
      viewport: viewportRef.current,
    })

    reconcileFollowMode()

    // While follow-output is engaged the scroller is already closing any gap a
    // streamed chunk just opened, so publishing it as scrollable toward the
    // end would strobe the scroll button once per chunk. Reconcile runs on the
    // raw geometry first, so a commit that releases follow still publishes the
    // gap it released over.
    const publishedState =
      modeRef.current === "following-bottom" ? { ...nextState, end: false } : nextState

    writeStateAttributes(publishedState)
    stateStore.setSnapshot(publishedState)
  }, [reconcileFollowMode, stateStore, writeStateAttributes])

  const scheduleStateCommit = React.useCallback(() => {
    if (stateFrameRef.current !== null) {
      return
    }

    stateFrameRef.current = window.requestAnimationFrame(() => {
      stateFrameRef.current = null
      commitScrollState()
    })
  }, [commitScrollState])

  const scheduleVisibilitySync = React.useCallback(() => {
    if (!visibilityStore.hasListeners()) {
      return
    }

    if (visibilityFrameRef.current !== null) {
      return
    }

    visibilityFrameRef.current = window.requestAnimationFrame(() => {
      visibilityFrameRef.current = null

      // A frame can outlive the last unsubscribe. Recomputing here would
      // overwrite the EMPTY snapshot that teardown just wrote, leaving a stale
      // value for the next subscriber to read.
      if (!visibilityStore.hasListeners()) {
        return
      }

      visibilityStore.setSnapshot(
        getMessageScrollerVisibilityState({
          jumpTarget: jumpTargetRef.current?.element,
          content: contentRef.current,
          scrollMargin: scrollMarginRef.current,
          viewport: viewportRef.current,
          visibleMessageIds: visibleMessageIdsRef.current,
        }),
      )
    })
  }, [visibilityStore])

  const { flushPendingScrollToMessage, reholdJump, scrollToEnd, scrollToMessage, scrollToStart } =
    useMessageScrollerCommands({
      refs,
      commitScrollState,
      scheduleStateCommit,
      scheduleVisibilitySync,
    })

  const restorePrependedAnchor = React.useCallback(() => {
    const anchor = prependRestoreRef.current
    const viewport = viewportRef.current

    if (!anchor || !viewport || !anchor.element.isConnected) {
      return false
    }

    // Compare the anchor relative to the viewport, not to the content. Native
    // scroll anchoring leaves the viewport-relative position unchanged, so this
    // is a no-op where the browser already handled the prepend and only corrects
    // the scroll where it did not (e.g. Safari) — without trusting a capability
    // flag, which some engines report incorrectly.
    const nextViewportTop = getElementViewportTop(anchor.element, viewport)
    const delta = nextViewportTop - anchor.viewportTop

    if (Math.abs(delta) <= SCROLL_POSITION_EPSILON) {
      return false
    }

    viewport.scrollTop += delta
    anchor.viewportTop = getElementViewportTop(anchor.element, viewport)
    scheduleStateCommit()
    scheduleVisibilitySync()

    return true
  }, [scheduleStateCommit, scheduleVisibilitySync])

  const capturePrependAnchor = React.useCallback(() => {
    const content = contentRef.current
    const viewport = viewportRef.current

    if (!content || !viewport) {
      prependRestoreRef.current = null

      return
    }

    const anchor = getFirstVisibleMessageItem({
      content,
      viewport,
    })

    prependRestoreRef.current = anchor
      ? {
          element: anchor,
          viewportTop: getElementViewportTop(anchor, viewport),
        }
      : null
  }, [])

  const schedulePendingScrollToMessageFlush = React.useCallback(() => {
    if (pendingScrollFrameRef.current !== null) {
      return
    }

    pendingScrollFrameRef.current = window.requestAnimationFrame(() => {
      pendingScrollFrameRef.current = null

      if (flushPendingScrollToMessage()) {
        capturePrependAnchor()
      }
    })
  }, [capturePrependAnchor, flushPendingScrollToMessage])

  const applyDefaultScrollPosition = React.useCallback(() => {
    if (
      !defaultScrollPosition ||
      defaultScrollPositionAppliedRef.current ||
      itemCountRef.current === 0
    ) {
      return false
    }

    const handled =
      defaultScrollPosition === "end"
        ? scrollToEnd({ behavior: "auto" })
        : scrollToStart({ behavior: "auto" })

    if (!handled) {
      return false
    }

    markDefaultScrollPositionApplied(refs)

    return true
  }, [defaultScrollPosition, scrollToEnd, scrollToStart])

  const followEnd = React.useCallback(() => {
    if (modeRef.current !== "following-bottom" || !autoScrollRef.current) {
      return false
    }

    return scrollToEnd({ behavior: "auto" })
  }, [scrollToEnd])

  const handleContentChange = React.useCallback(() => {
    const content = contentRef.current

    if (!content) {
      return
    }

    const items = getMessageScrollerItems(content)
    const previousItemCount = itemCountRef.current
    const previousFirstMessage = firstMessageRef.current
    const previousLastTurn = lastTurnRef.current
    const lastTurn = items.findLast((item) => item.dataset.scrollAnchor === "true") ?? null
    const firstMessage = items.find((item) => item.dataset.messageId) ?? null

    itemCountRef.current = items.length
    firstMessageRef.current = firstMessage
    lastTurnRef.current = lastTurn

    // Reconcile the scroll position with the new content. Every path re-captures
    // the prepend anchor afterward, so each branch just returns.
    //
    // Branch order is load-bearing: first-content, prepended, appended, updated.
    const reconcileScrollPosition = () => {
      if (flushPendingScrollToMessage()) {
        return
      }

      if (previousItemCount === 0) {
        if (applyDefaultScrollPosition()) {
          return
        }

        if (items.length > 0 && autoScrollRef.current && scrollToEnd({ behavior: "auto" })) {
          return
        }

        commitScrollState()
        scheduleVisibilitySync()

        return
      }

      const didPrepend =
        preserveScrollOnPrependRef.current &&
        previousFirstMessage !== null &&
        previousFirstMessage !== firstMessage &&
        items.includes(previousFirstMessage)

      if (didPrepend) {
        // Prepended rows are not new appends. Restore the prior scroll position.
        // The restore is a no-op where native scroll anchoring already did it.
        restorePrependedAnchor()

        return
      }

      const wasAtEnd = !stateStore.getSnapshot().end

      if (
        autoScrollRef.current &&
        lastTurn &&
        lastTurn !== previousLastTurn &&
        (wasAtEnd || modeRef.current === "holding-position")
      ) {
        scrollToEnd({ behavior: "auto" })

        return
      }

      // Other appends (and content-only updates) fall through here:
      // keep following the end if we still are, otherwise just recommit state.
      if (!followEnd()) {
        commitScrollState()
        scheduleVisibilitySync()
      }
    }

    reconcileScrollPosition()
    capturePrependAnchor()
  }, [
    applyDefaultScrollPosition,
    capturePrependAnchor,
    commitScrollState,
    flushPendingScrollToMessage,
    followEnd,
    restorePrependedAnchor,
    scheduleVisibilitySync,
    scrollToEnd,
  ])

  const handleResize = React.useCallback(() => {
    if (followEnd() || reholdJump()) {
      return
    }

    scheduleStateCommit()
    scheduleVisibilitySync()
  }, [followEnd, reholdJump, scheduleStateCommit, scheduleVisibilitySync])

  const observeVisibility = React.useCallback(() => {
    const viewport = viewportRef.current

    if (!viewport || !visibilityStore.hasListeners()) {
      return
    }

    if (typeof IntersectionObserver === "undefined") {
      scheduleVisibilitySync()

      return
    }

    if (!visibilityObserverRef.current) {
      visibilityObserverRef.current = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            const messageId = (entry.target as HTMLElement).dataset.messageId

            if (!messageId) {
              continue
            }

            if (entry.isIntersecting) {
              visibleMessageIdsRef.current.add(messageId)
            } else {
              visibleMessageIdsRef.current.delete(messageId)
            }
          }

          scheduleVisibilitySync()
        },
        {
          root: viewport,
          // Shrink the root's top edge to the reading line so a previous turn
          // peeking in the scrollMargin band is not reported as visible, keeping
          // visibleMessageIds consistent with currentAnchorId. Captured at observe
          // time; a prop change rebuilds the observer on resubscribe.
          rootMargin: `${-scrollMarginRef.current}px 0px 0px 0px`,
          threshold: [0, 0.01, 0.5, 1],
        },
      )
    }

    messageElementsRef.current.forEach((element) => {
      visibilityObserverRef.current?.observe(element)
    })
    scheduleVisibilitySync()
  }, [scheduleVisibilitySync, visibilityStore])

  const unobserveVisibility = React.useCallback(() => {
    if (visibilityFrameRef.current !== null) {
      window.cancelAnimationFrame(visibilityFrameRef.current)
      visibilityFrameRef.current = null
    }

    visibilityObserverRef.current?.disconnect()
    visibilityObserverRef.current = null
    visibleMessageIdsRef.current.clear()
    visibilityStore.setSnapshot(EMPTY_MESSAGE_SCROLLER_VISIBILITY_STATE)
  }, [visibilityStore])

  const registerMessage = React.useCallback<MessageScrollerRegisterMessage>(
    (messageId, element, removedElement) => {
      if (element) {
        messageElementsRef.current.set(messageId, element)
        visibilityObserverRef.current?.observe(element)
        scheduleVisibilitySync()

        if (pendingScrollToMessageRef.current?.messageId === messageId) {
          schedulePendingScrollToMessageFlush()
        }

        return
      }

      if (removedElement && messageElementsRef.current.get(messageId) === removedElement) {
        messageElementsRef.current.delete(messageId)
        visibleMessageIdsRef.current.delete(messageId)
        visibilityObserverRef.current?.unobserve(removedElement)
        scheduleVisibilitySync()
      }
    },
    [schedulePendingScrollToMessageFlush, scheduleVisibilitySync],
  )

  const holdPosition = React.useCallback(() => {
    const wasAtEnd = modeRef.current === "holding-position" || !stateStore.getSnapshot().end

    modeRef.current = wasAtEnd ? "holding-position" : "free-scrolling"

    const viewport = viewportRef.current

    if (!viewport) {
      return
    }

    viewport.style.overflowAnchor = wasAtEnd ? "none" : ""
    lastScrollTopRef.current = viewport.scrollTop
  }, [])

  const keepFollowingEnd = React.useCallback(() => {
    if (modeRef.current === "holding-position" || !stateStore.getSnapshot().end) {
      scrollToEnd({ behavior: "auto" })
    }
  }, [scrollToEnd, stateStore])

  const mirrorStateAttributes = React.useCallback(
    () => writeStateAttributes(stateStore.getSnapshot()),
    [stateStore, writeStateAttributes],
  )

  const setRootElement = useElementRef(rootRef, mirrorStateAttributes)
  const setViewportElement = useElementRef(viewportRef, mirrorStateAttributes)

  const setContentElement = React.useCallback((element: HTMLDivElement | null) => {
    contentRef.current = element
  }, [])

  const syncAfterScroll = React.useCallback(() => {
    commitScrollState()
    scheduleVisibilitySync()
    capturePrependAnchor()
  }, [capturePrependAnchor, commitScrollState, scheduleVisibilitySync])

  const context = React.useMemo<MessageScrollerContextValue>(
    () => ({
      handleContentChange,
      handleResize,
      holdPosition,
      keepFollowingEnd,
      observeVisibility,
      pendingDefaultScrollStore,
      preserveScrollOnPrependRef,
      scrollToEnd,
      scrollToMessage,
      scrollToStart,
      setContentElement,
      setRootElement,
      setViewportElement,
      stateStore,
      syncAfterScroll,
      unobserveVisibility,
      viewportRef,
      visibilityStore,
    }),
    [
      handleContentChange,
      handleResize,
      holdPosition,
      keepFollowingEnd,
      observeVisibility,
      pendingDefaultScrollStore,
      scrollToEnd,
      scrollToMessage,
      scrollToStart,
      setContentElement,
      setRootElement,
      setViewportElement,
      stateStore,
      syncAfterScroll,
      unobserveVisibility,
      visibilityStore,
    ],
  )

  React.useLayoutEffect(() => {
    if (applyDefaultScrollPosition()) {
      return
    }

    if (itemCountRef.current === 0) {
      clearPendingDefaultScroll(refs)
    }
  }, [applyDefaultScrollPosition])

  React.useEffect(() => {
    return () => {
      // Reset every ref after cancelling. StrictMode replays effects on the same
      // refs (unmount then remount), so a frame id left non-null here makes the
      // scheduler on remount think a frame is still pending and never reschedule.
      if (stateFrameRef.current !== null) {
        window.cancelAnimationFrame(stateFrameRef.current)
        stateFrameRef.current = null
      }

      if (visibilityFrameRef.current !== null) {
        window.cancelAnimationFrame(visibilityFrameRef.current)
        visibilityFrameRef.current = null
      }

      if (pendingScrollFrameRef.current !== null) {
        window.cancelAnimationFrame(pendingScrollFrameRef.current)
        pendingScrollFrameRef.current = null
      }

      visibilityObserverRef.current?.disconnect()
      visibilityObserverRef.current = null
    }
  }, [])

  React.useLayoutEffect(() => {
    if (autoScroll && modeRef.current === "following-bottom" && itemCountRef.current > 0) {
      scrollToEnd({ behavior: "auto" })

      return
    }

    commitScrollState()
  }, [autoScroll, commitScrollState, scrollToEnd])

  return {
    context,
    registerMessage,
  }
}

export { useMessageScrollerController }
