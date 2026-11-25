// What the owner is asked before a message leaves for Qoder through the engine's outbound bridge (QcaOutboundWorker#poll). Pure.
//
// Two kinds of delivery reach the review. An Agent of this computer calling a Qoder Cloud Agent sends what that Agent chose to say. A MENTION
// IN A GROUP sends the group's transcript excerpt as the engine renders it for any member's turn: the recent messages of the group, oldest
// first, including what the other members wrote. The review carries no marker of which it is, so a group delivery is recognised by the
// engine's own opening line of a turn (VoxLoom `renderTurnInput`: `You are "<Agent>", a member of the group chat "<group>". Members: ...`).
// A delivery that does not look like that is read as an Agent's call, which is the older wording: the safe default is the stricter, more
// general text, never a claim about a group that may not be one.
import type { QcaOutboundReview } from "../../vendor/voxloom-agent-client/src/index.ts"

const GROUP_TURN = /^You are "[^"\n]{1,200}", a member of the group chat "([^\n]{1,300}?)"\. Members: /u

/** The group's name when `message` is a group turn's transcript excerpt, else null. */
export function groupTurnOf(message: string): string | null {
  const found = GROUP_TURN.exec(message)
  return found === null ? null : found[1]!
}

export interface ReviewText { title: string; detail: string; button: string; group: string | null }

export function reviewText(pending: Pick<QcaOutboundReview, "message" | "target" | "operation">): ReviewText {
  const group = groupTurnOf(pending.message)
  if (group === null) {
    return {
      group: null,
      title: "授权 QCA ↔ VoxLoom 双向协作？",
      detail: `一次授权，长期有效（重启后不再询问），覆盖所有 QCA 连接与本机所有助手，不再逐条或逐助手询问：\n` +
        `· 本机助手可向 QCA 连接发消息并接收其回复，QCA 也可调用本机助手。\n` +
        `· 消息内容即助手能读到的内容，可能外发。可在 bot 管理页随时撤销。\n\n` +
        `本次待发消息：\n${pending.message}`,
      button: "授权协作",
    }
  }
  const name = pending.target.name
  return {
    group,
    title: `把群聊「${group}」的内容发送给 Qoder？ · Send this group's messages to Qoder?`,
    detail: `群聊「${group}」里有人 @提及了 Qoder 助手「${name}」。它运行在 Qoder 云端（你的 Qoder 账号下），要回答，下面这段群聊记录（包括其他成员的发言）会发送到 Qoder。\n` +
      `"${group}": ${name} was mentioned. It runs in Qoder's cloud on your Qoder account, so the transcript excerpt below, including what the other members wrote, will be sent to Qoder.\n\n` +
      `授权是一次性的长期授权，与 QCA 助手协作共用（重启后不再询问），覆盖所有 QCA 连接，之后群聊里再 @提及任何 Qoder 助手都不再询问，也不再逐条显示发送内容。可在 bot 管理页随时撤销。\n` +
      `Allowing is one standing authorization shared with QCA collaboration (kept after a restart): from then on, a mention of any Qoder Agent in any group is sent without asking again. Revoke it any time on the bot page.\n\n` +
      `本次待发内容 / What will be sent:\n${pending.message}`,
    button: "授权并发送 · Allow and send",
  }
}
