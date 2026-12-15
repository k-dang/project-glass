// WARNING: Test runs from several worktrees share one machine, so each takes half of it. A CI runner serves one run and keeps Vitest's default.
export const workerCap = process.env["CI"] ? {} : { maxWorkers: "50%" }
