import type { FlybotsApi } from "../shared/ipc.ts"

declare global {
  interface Window {
    /** Exposed by the preload script. */
    flybots: FlybotsApi
  }
}
export {}
