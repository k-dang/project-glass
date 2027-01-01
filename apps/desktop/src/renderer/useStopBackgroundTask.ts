import { useAtomSet, useAtomValue } from "@effect/atom-react"
import type { BackgroundTask } from "@glass/contracts"
import { AsyncResult } from "effect/reactivity"
import { problemText, settledProblem } from "./problems"
import { stopBackgroundTaskAtom, ThreadBackgroundTask } from "./threadsArea"

export const useStopBackgroundTask = (threadId: string, task: BackgroundTask) => {
  const atom = stopBackgroundTaskAtom(new ThreadBackgroundTask({ threadId, taskId: task.taskId }))
  const stopped = useAtomValue(atom)
  const stop = useAtomSet(atom)
  const problem = settledProblem(stopped)
  const stopping = stopped.waiting || AsyncResult.isSuccess(stopped)

  return {
    stop: () => stop(),
    stopping,
    label: `${stopping ? "Stopping" : "Stop"} ${task.description}`,
    problem: problem === null ? null : problemText(problem),
  }
}
