import { plural } from "./plural"

export function FailedCount(props: { count: number; noun?: string }) {
  const { count, noun } = props

  return (
    count > 0 && (
      <>
        {" · "}
        <span className="text-destructive">
          {noun === undefined ? count : plural(count, noun)} failed
        </span>
      </>
    )
  )
}
