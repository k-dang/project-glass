export const workerCap = process.env["CI"] ? {} : { maxWorkers: "25%" }
