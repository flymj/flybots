// The Electron main process and the browser-compatible Agent SDK both use Web Crypto.
// Some Electron runtimes expose it only through the built-in Node module.
import { webcrypto } from "node:crypto"

if (typeof globalThis.crypto === "undefined") {
  Object.defineProperty(globalThis, "crypto", { value: webcrypto, configurable: true })
}
