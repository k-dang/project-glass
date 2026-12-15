export function startViewTransition(options: StartViewTransitionOptions) {
  const transition = document.startViewTransition(options)

  // WARNING: a hidden or covered window skips the transition and rejects `ready`; left uncaught, that is an unhandled rejection.
  transition.ready.catch(() => {})

  return transition
}
