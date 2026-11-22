// The per-conversation management switch and its pause notes were removed with the 2026-11-22 permission model:
// owner-interactive runs manage directly, and lifecycle changes wait for owner approval in the Changes card.
// Only the version hint remains, for surfaces that need a newer VoxLoom.
export const NEEDS_NEWER_VOXLOOM = "Managing VoxLoom from a conversation needs a newer VoxLoom (Agent API revision 4). Update it with: voxloom update"
