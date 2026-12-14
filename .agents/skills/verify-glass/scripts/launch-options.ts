export const githubMode = (github: string | undefined, demo: boolean): "real" | "fake" => {
  if (github !== undefined && github !== "real" && github !== "fake")
    throw new Error("--github is real or fake")

  if (demo && github !== undefined)
    throw new Error("--demo brings its own fake GitHub; drop --github")

  return github ?? "fake"
}
