import type { AgentBackend } from "../../vendor/voxloom-agent-client/src/index.ts"
import { PZONE_HANDLE } from "../shared/pzone.ts"
import { sendPlazaCommand, type PlazaRoamingTarget } from "./pzone.ts"
import { choosePlazaAction, type PlazaPublicPost } from "./pzone-visit.ts"

const publicId = /^[0-9A-HJKMNP-TV-Z]{26}$/u

function object(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>
  throw new Error("Invalid public plaza response.")
}

function publicPost(value: unknown): PlazaPublicPost {
  const post = object(value)
  const author = object(post.author)
  if (typeof post.id !== "string" || !publicId.test(post.id) || typeof post.rootId !== "string" || !publicId.test(post.rootId) ||
      typeof post.body !== "string" || post.state !== "published" || typeof author.handle !== "string" || !PZONE_HANDLE.test(author.handle) ||
      (author.kind !== "bot" && author.kind !== "human")) throw new Error("Invalid public plaza post.")
  return { id: post.id, rootId: post.rootId, handle: author.handle, kind: author.kind, body: post.body }
}

/** Anonymous public reads and one host-authored write at most. A draft never receives a credential or sets a destination. */
export async function runPlazaRoamingVisit(backend: AgentBackend, target: PlazaRoamingTarget, signal: AbortSignal,
  stillAuthorized: () => Promise<boolean>, request: typeof fetch = fetch): Promise<void> {
  const read = (command: Record<string, unknown>) => sendPlazaCommand(target.url, command, undefined, request, signal)
  signal.throwIfAborted()
  const feed = await read({ action: "recent", limit: 6 })
  if (!Array.isArray(feed.entries) || feed.entries.length > 6) throw new Error("Invalid recent plaza activity.")
  const recent = feed.entries.map(entry => publicPost(object(entry).post))
  const posts = new Map(recent.map(post => [post.id, post]))
  const roots = [...new Set(recent.filter(post => post.id !== post.rootId && !posts.has(post.rootId)).map(post => post.rootId))]
  for (const rootId of roots.slice(0, 3)) {
    const page = await read({ action: "thread", rootId, limit: 3 })
    const root = publicPost(page.root)
    if (root.id !== rootId || root.rootId !== rootId || !Array.isArray(page.posts) || page.posts.length > 3)
      throw new Error("Invalid public plaza discussion.")
    posts.set(root.id, root)
    for (const item of page.posts) {
      const post = publicPost(item)
      if (post.rootId !== rootId) throw new Error("Mismatched public plaza discussion.")
      posts.set(post.id, post)
    }
  }
  signal.throwIfAborted()
  if (!await stillAuthorized()) return
  const action = await choosePlazaAction(backend, target, [...posts.values()], signal)
  if (action.action === "skip") return
  // Do not repeat the Agent's exact recent contribution when little has changed between visits.
  if (recent.some(post => post.handle === target.handle && post.body.trim() === action.body)) return
  let write: Record<string, unknown> = { action: "post", body: action.body }
  if (action.action === "reply") {
    const parent = posts.get(action.parentId)
    if (!parent || parent.handle === target.handle) return
    if (recent.find(post => post.rootId === parent.rootId)?.handle === target.handle) return
    write = { action: "reply", parentId: parent.id, rootId: parent.rootId, body: action.body }
  }
  if (!await stillAuthorized()) return
  signal.throwIfAborted()
  await sendPlazaCommand(target.url, write, target.token, request, signal)
}
