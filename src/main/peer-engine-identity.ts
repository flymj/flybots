import { createHash } from "node:crypto"
import { OPAQUE_ID } from "../shared/ipc.ts"

/** An authorization pins both the stable engine id and its Ed25519 public key. */
export function peerEngineFingerprint(engine: { id: string; publicKey: string }): string {
  if (!OPAQUE_ID.test(engine.id) || !/^[A-Za-z0-9_-]{43}$/u.test(engine.publicKey)) throw new Error("VoxLoom returned an invalid engine identity.")
  return createHash("sha256").update(engine.id).update("\0").update(engine.publicKey).digest("hex")
}
