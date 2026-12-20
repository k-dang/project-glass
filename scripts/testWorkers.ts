// WARNING: Each worktree runs desktop and server concurrently, so both apps get this cap independently.
export const workerCap = process.env["CI"] ? {} : { maxWorkers: "25%" }
