import type * as React from "react"

export const skipNull =
  <T>(onValueChange: ((value: T) => void) | undefined) =>
  (value: T | null) => {
    if (value !== null) onValueChange?.(value)
  }

// WARNING: ui-sdk submits the form on Enter from a checkbox or radio, but Glass's forms (Finish your Review, Inbox answers) submit only from their buttons.
export const ignoreEnter =
  <E extends React.KeyboardEvent>(onKeyDown: ((event: E) => void) | undefined) =>
  (event: E) => {
    onKeyDown?.(event)

    if (event.key === "Enter") event.preventDefault()
  }
