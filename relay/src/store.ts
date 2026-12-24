import { Database } from "bun:sqlite"
import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from "node:crypto"

/** The relay never keeps a registration secret: only this hash is stored. */
export function hashRegistrationSecret(secret: string): string {
  return createHash("sha256").update(secret, "utf8").digest("hex")
}

export interface WebhookBinding {
  endpointId: string
  signingSecret: string
}

export interface SessionState {
  eventType: string
  eventTimeMs: number
}

export interface Diagnostic {
  kind: string
  detail: string
  at: number
}

/**
 * SQLite-backed relay state. Registration secrets are stored as SHA-256 hashes;
 * webhook signing secrets are AES-256-GCM encrypted with the configured key.
 * No PAT and no message body is ever written here.
 */
export class RelayStore {
  readonly path: string
  private readonly db: Database
  private readonly key: Buffer

  constructor(path: string, encryptionKey: Uint8Array) {
    if (encryptionKey.byteLength !== 32) {
      throw new Error("relay encryption key must be exactly 32 bytes (AES-256-GCM); generate one with: openssl rand -base64 32")
    }
    this.path = path
    this.key = Buffer.from(encryptionKey)
    this.db = new Database(path, { create: true })
    // Overwrite deleted rows, so a removed installation's hash, token and secret do not stay readable in the file.
    // Some SQLite builds (macOS) default to this; the one bun ships on Linux does not.
    this.db.exec("PRAGMA secure_delete = ON")
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS installations (
        id TEXT PRIMARY KEY,
        secret_hash TEXT NOT NULL,
        apns_token TEXT,
        token_updated_at INTEGER,
        endpoint_id TEXT,
        signing_secret_enc TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS deliveries (
        webhook_id TEXT PRIMARY KEY,
        installation_id TEXT NOT NULL,
        received_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS deliveries_received_at ON deliveries (received_at);
      CREATE TABLE IF NOT EXISTS session_state (
        installation_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        event_time_ms INTEGER NOT NULL,
        PRIMARY KEY (installation_id, session_id)
      );
      CREATE TABLE IF NOT EXISTS diagnostics (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL,
        detail TEXT NOT NULL,
        at INTEGER NOT NULL
      );
    `)
  }

  close(): void {
    this.db.close()
  }

  hasInstallation(id: string): boolean {
    return this.db.query("SELECT 1 FROM installations WHERE id = ?").get(id) !== null
  }

  createInstallation(id: string, registrationSecret: string): void {
    if (this.hasInstallation(id)) throw new Error(`installation already registered: ${id}`)
    this.db.query("INSERT INTO installations (id, secret_hash, created_at) VALUES (?, ?, ?)")
      .run(id, hashRegistrationSecret(registrationSecret), Date.now())
  }

  verifySecret(id: string, secret: string): boolean {
    const row = this.db.query("SELECT secret_hash FROM installations WHERE id = ?").get(id) as { secret_hash: string } | null
    if (!row) return false
    const stored = Buffer.from(row.secret_hash, "utf8")
    const presented = Buffer.from(hashRegistrationSecret(secret), "utf8")
    return stored.length === presented.length && timingSafeEqual(stored, presented)
  }

  countInstallations(): number {
    const row = this.db.query("SELECT COUNT(*) AS n FROM installations").get() as { n: number }
    return row.n
  }

  setApnsToken(id: string, token: string): void {
    this.db.query("UPDATE installations SET apns_token = ?, token_updated_at = ? WHERE id = ?").run(token, Date.now(), id)
  }

  getApnsToken(id: string): string | null {
    const row = this.db.query("SELECT apns_token FROM installations WHERE id = ?").get(id) as { apns_token: string | null } | null
    return row?.apns_token ?? null
  }

  clearApnsToken(id: string): void {
    this.db.query("UPDATE installations SET apns_token = NULL, token_updated_at = ? WHERE id = ?").run(Date.now(), id)
  }

  setWebhookBinding(id: string, endpointId: string, signingSecret: string): void {
    this.db.query("UPDATE installations SET endpoint_id = ?, signing_secret_enc = ? WHERE id = ?")
      .run(endpointId, this.encrypt(signingSecret), id)
  }

  getWebhookBinding(id: string): WebhookBinding | null {
    const row = this.db.query("SELECT endpoint_id, signing_secret_enc FROM installations WHERE id = ?")
      .get(id) as { endpoint_id: string | null; signing_secret_enc: string | null } | null
    if (!row?.endpoint_id || !row.signing_secret_enc) return null
    return { endpointId: row.endpoint_id, signingSecret: this.decrypt(row.signing_secret_enc) }
  }

  deleteInstallation(id: string): void {
    // One transaction: a crash mid-delete never leaves orphaned bindings or dedupe rows.
    this.db.transaction(() => {
      this.db.query("DELETE FROM deliveries WHERE installation_id = ?").run(id)
      this.db.query("DELETE FROM session_state WHERE installation_id = ?").run(id)
      this.db.query("DELETE FROM installations WHERE id = ?").run(id)
    })()
  }

  /** Returns false when this Webhook-ID was already processed (at-least-once dedupe).
   * Also used as the atomic pre-send claim: INSERT OR IGNORE lets exactly one concurrent caller win. */
  markDelivered(webhookId: string, installationId: string): boolean {
    const result = this.db.query("INSERT OR IGNORE INTO deliveries (webhook_id, installation_id, received_at) VALUES (?, ?, ?)")
      .run(webhookId, installationId, Date.now())
    return result.changes > 0
  }

  /** Releases a pre-send claim after a retryable failure so QCA's redelivery is processed again. */
  unmarkDelivered(webhookId: string): void {
    this.db.query("DELETE FROM deliveries WHERE webhook_id = ?").run(webhookId)
  }

  /** TTL cleanup: dedupe rows older than the cutoff are dropped. Returns how many were removed. */
  pruneDeliveries(receivedBeforeMs: number): number {
    return this.db.query("DELETE FROM deliveries WHERE received_at < ?").run(receivedBeforeMs).changes
  }

  countApnsTokens(): number {
    const row = this.db.query("SELECT COUNT(*) AS n FROM installations WHERE apns_token IS NOT NULL").get() as { n: number }
    return row.n
  }

  hasDelivered(webhookId: string): boolean {
    return this.db.query("SELECT 1 FROM deliveries WHERE webhook_id = ?").get(webhookId) !== null
  }

  /** Applies an event only when it is newer than the stored state; late events never overwrite. */
  applySessionEvent(installationId: string, sessionId: string, eventType: string, eventTimeMs: number): "applied" | "stale" {
    const result = this.db.query(`
      INSERT INTO session_state (installation_id, session_id, event_type, event_time_ms) VALUES (?, ?, ?, ?)
      ON CONFLICT (installation_id, session_id) DO UPDATE SET
        event_type = excluded.event_type, event_time_ms = excluded.event_time_ms
      WHERE excluded.event_time_ms > session_state.event_time_ms
    `).run(installationId, sessionId, eventType, eventTimeMs)
    return result.changes > 0 ? "applied" : "stale"
  }

  getSessionState(installationId: string, sessionId: string): SessionState | null {
    const row = this.db.query("SELECT event_type, event_time_ms FROM session_state WHERE installation_id = ? AND session_id = ?")
      .get(installationId, sessionId) as { event_type: string; event_time_ms: number } | null
    return row ? { eventType: row.event_type, eventTimeMs: row.event_time_ms } : null
  }

  /** Diagnostics carry sanitized reason codes only — never tokens, secrets or bodies. */
  recordDiagnostic(kind: string, detail: string): void {
    this.db.query("INSERT INTO diagnostics (kind, detail, at) VALUES (?, ?, ?)").run(kind, detail, Date.now())
    this.db.exec("DELETE FROM diagnostics WHERE id NOT IN (SELECT id FROM diagnostics ORDER BY id DESC LIMIT 200)")
  }

  diagnostics(limit = 20): Diagnostic[] {
    return this.db.query("SELECT kind, detail, at FROM diagnostics ORDER BY id DESC LIMIT ?").all(limit) as Diagnostic[]
  }

  private encrypt(plaintext: string): string {
    const iv = randomBytes(12)
    const cipher = createCipheriv("aes-256-gcm", this.key, iv)
    const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()])
    return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString("base64")
  }

  private decrypt(encoded: string): string {
    const raw = Buffer.from(encoded, "base64")
    const iv = raw.subarray(0, 12)
    const tag = raw.subarray(12, 28)
    const ciphertext = raw.subarray(28)
    const decipher = createDecipheriv("aes-256-gcm", this.key, iv)
    decipher.setAuthTag(tag)
    try {
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8")
    } catch {
      throw new Error("stored signing secret cannot be decrypted: RELAY_ENCRYPTION_KEY does not match the key used to write it")
    }
  }
}