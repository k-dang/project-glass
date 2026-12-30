export function Problem({ problem }: { problem: string | null }) {
  return (
    problem !== null && (
      <p role="alert" className="text-xs text-destructive">
        {problem}
      </p>
    )
  )
}
