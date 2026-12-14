import { vi } from "vite-plus/test"
import { waitLimit } from "../../server/test/until.ts"

export const eventually = <T>(callback: () => T | Promise<T>) =>
  vi.waitFor(callback, { timeout: waitLimit })
