# Flybots agent instructions

Flybots is the desktop app for talking to personal agents: an Electron shell
that runs VoxLoom as a sidecar and speaks to it — and to other agent backends
("bots") — only through `@voxloom/agent-client`. It contains no VoxLoom code.

Read `docs/design/2026-11-14-flybots-design.md` before changing the process
model, the IPC surface or how credentials are held.

## Invariants

- The renderer never holds a key or an origin it can call. Every agent call
  goes through the main process over the typed IPC surface in
  `src/shared/ipc.ts`; the renderer runs with `contextIsolation`, no Node
  integration and a sandbox.
- The app never embeds or imports VoxLoom source. It starts the `voxloom`
  binary (`voxloom up --exit-with-parent --json`) or attaches to one already
  running, and stops only a sidecar it started itself.
- `vendor/voxloom-agent-client/` is a verbatim copy of VoxLoom's
  `sdk/agent-client`. Never edit it; run `bun scripts/sync-agent-client.ts`
  and commit the result. The freshness test fails when the copy drifts from a
  sibling `../voxloom` checkout.
- A failure always states its reason and what the user can do (no model yet,
  executor not connected, VoxLoom not installed). Nothing is papered over.

## Dual remote submit

| remote | URL | default branch |
|---|---|---|
| `origin` | `https://origin.cursor.com/flymj/flybots.git` | `main` |
| `alibaba` | `git@gitlab.alibaba-inc.com:luoti.mj/flybots.git` | synced by the owner |

Push with an explicit refspec (`git push origin HEAD:main`). Never force-push.

## Validation

```bash
bun install --frozen-lockfile
bun test
bun run typecheck
bun run build
```

Preserve unrelated dirty files. Stage only files that belong to the task.
