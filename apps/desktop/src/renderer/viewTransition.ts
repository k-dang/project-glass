export function startViewTransition(options: StartViewTransitionOptions) {
  const transition = document.startViewTransition(options)

  transition.ready.catch(() => {})

  return transition
}
