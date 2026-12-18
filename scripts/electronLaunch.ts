import { join } from "node:path"

const hideWindow = join(import.meta.dirname, "../apps/desktop/e2e/background.cjs")

export const hideAutomatedWindows = process.platform !== "linux" || !process.env["CI"]

export const electronArgs = (
  directory: string,
  {
    userData,
    background = true,
    preloads = [],
  }: {
    readonly userData?: string | undefined
    readonly background?: boolean
    readonly preloads?: ReadonlyArray<string>
  },
) => {
  const args: string[] = []

  if (background && hideAutomatedWindows) {
    if (process.platform === "win32")
      args.push(
        "--disable-features=CalculateNativeWinOcclusion",
        "--disable-backgrounding-occluded-windows",
      )

    args.push("-r", hideWindow)
  }

  for (const preload of preloads) args.push("-r", preload)
  args.push(directory)

  if (userData) args.push(`--user-data-dir=${userData}`)

  return args
}
