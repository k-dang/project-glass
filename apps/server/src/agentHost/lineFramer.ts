// WARNING: pi's and Codex's RPC are LF-framed; readline also splits on U+2028 and U+2029, which JSON strings may hold (pi docs/rpc.md).
export const lineFramer = () => {
  let pending: Array<string> = []

  return (chunk: string) => {
    const lines: Array<string> = []
    let start = 0

    for (let end = chunk.indexOf("\n"); end !== -1; end = chunk.indexOf("\n", start)) {
      const line = pending.join("") + chunk.slice(start, end)
      pending = []
      lines.push(line.endsWith("\r") ? line.slice(0, -1) : line)
      start = end + 1
    }

    if (start < chunk.length) pending.push(chunk.slice(start))

    return lines
  }
}
