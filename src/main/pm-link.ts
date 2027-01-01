import { createHash } from "node:crypto"
import { accessSync, constants, lstatSync, readFileSync } from "node:fs"
import { join } from "node:path"
import type { Command, Snapshot } from "../../vendor/pm-link/contracts.ts"
import { AgentApiError } from "../../vendor/voxloom-agent-client/src/index.ts"

/** Only a checked helper PNG can enter this in-memory, script-free viewer. No Flybots preload or shared profile. */
export function closeInvitationKey(input: { type: string; key: string; isAutoRepeat: boolean; meta: boolean; control: boolean; alt: boolean; shift: boolean }) {
  if (input.type !== "keyDown" || input.isAutoRepeat || input.alt || input.shift) return false
  return input.key === "Escape" ? !input.meta && !input.control : input.key.toLowerCase() === "w" && input.meta !== input.control
}

export function invitationViewer(png: unknown) {
  const prefix = "data:image/png;base64,"
  if (typeof png !== "string" || png.length > 2_000_000 || !/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/u.test(png)) {
    throw new Error("invalid_invitation_image")
  }
  const bytes = Buffer.from(png.slice(prefix.length), "base64")
  if (bytes.length < 24 || !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
      bytes.toString("latin1", 12, 16) !== "IHDR" || bytes.readUInt32BE(16) !== bytes.readUInt32BE(20) ||
      bytes.readUInt32BE(16) === 0 || bytes.readUInt32BE(16) > 2048) throw new Error("invalid_invitation_image")
  // A plain link intercepted locally, without enabling scripts or loading a destination.
  const closeUrl = "https://pm-invitation.invalid/close"
  const html = `<!doctype html><html lang="zh"><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
    <title>Flybots · 一次性邀请</title>
    <style>body{box-sizing:border-box;display:flex;flex-direction:column;align-items:center;gap:8px;height:100vh;margin:0;padding:12px;text-align:center;font:13px system-ui;color:#222;background:white}
    h1,p{margin:0}h1{font-size:19px}img{min-height:0;flex:1;width:min(100%,380px);object-fit:contain;-webkit-user-drag:none}
    a{padding:7px 28px;border:1px solid #aaa;border-radius:8px;color:inherit;text-decoration:none}</style>
    <h1>用 Flybots 扫码添加</h1><p>邀请已复制。请只分享给可信的人，授权前先核对指纹。</p>
    <img alt="Agent 邀请二维码" src="${prefix}${bytes.toString("base64")}"><a href="${closeUrl}">关闭</a></html>`
  return {
    closeUrl,
    url: `data:text/html;charset=utf-8,${encodeURIComponent(html)}`,
    webPreferences: { partition: "pm-invitations", javascript: false, devTools: false, sandbox: true,
      contextIsolation: true, webSecurity: true, nodeIntegration: false, spellcheck: false },
  }
}

export function verifyPmHelper(resources: string): void {
  const path = join(resources, "pm-link")
  const file = lstatSync(path)
  const manifest = JSON.parse(readFileSync(join(resources, "pm-link.json"), "utf8"))
  if (!file.isFile() || !file.size || manifest.version !== 1 || manifest.size !== file.size ||
      manifest.sha256 !== createHash("sha256").update(readFileSync(path)).digest("hex")) throw new Error("pm_helper_mismatch")
  accessSync(path, constants.X_OK)
}

interface Prompt { message: string; detail: string; button: string }
type Call = (command: Command) => Promise<Snapshot>

/** Use only a locally known identity in a grant prompt. Names received from a peer are untrusted. */
async function consent(cmd: Command, call: Call): Promise<Prompt | undefined> {
  switch (cmd.op) {
    case "import":
      return { message: "从剪贴板添加 Agent？", detail: "Flybots 会读取剪贴板上的邀请，只创建等待对方授权的联系人。请先通过可信渠道核对指纹。", button: "读取并添加" }
    case "export":
      return { message: "生成一次性 Agent 邀请？", detail: "邀请会复制到剪贴板。对方需要你单独授权才能给这个收件箱发任务，不会获得本机工具权限。", button: "生成邀请" }
    case "copyIdentity":
      return { message: "复制这台设备的公开身份？", detail: "设备标识和公钥会写入剪贴板。请只提供给可信的中继管理员。", button: "复制" }
    case "disable":
      return { message: "停止共享此收件箱？", detail: "当前邀请会失效，所有获授权的联系人都会失去访问权限。已送达的消息无法收回。", button: "停止共享" }
    case "configure":
      if (cmd.network.mode === "custom") return {
        message: "使用自建中继？",
        detail: `${new URL(cmd.network.url).origin}\n此服务会看到连接双方的设备标识、时间和流量。请核对服务地址。`,
        button: "切换中继",
      }
      if (cmd.network.mode === "official") return { message: "切换到官方中继？", detail: "将替换当前的网络设置。官方服务启用后，设备会连接到 voxloom.cloud.run。", button: "使用官方中继" }
      if (cmd.network.mode === "auto") return { message: "使用自动网络？", detail: "将替换当前网络设置。自动模式先检查 104 工作网络，再检查官方服务；选定后持续使用同一网络。", button: "使用自动网络" }
      break
    case "grant": case "revoke": {
      const snapshot = await call({ op: "status" })
      const contact = snapshot.contacts.find(row => row.id === cmd.contactId && row.direction === "in")
      if (!contact || snapshot.binding?.route !== cmd.route || contact.state === "revoked" ||
          (cmd.op === "grant" && contact.state !== "pending")) throw new Error("invalid_contact")
      const who = `${contact.name.replace(/[\p{Cc}\p{Cf}]/gu, "").slice(0, 80)}\n设备指纹：${contact.fingerprint}`
      return cmd.op === "grant"
        ? { message: "允许此联系人向收件箱发任务？", detail: `${who}\n请先核对指纹。对方只能发送任务并查看自己的回执，不能操作本机工具。`, button: "允许" }
        : { message: "撤销此联系人的访问权限？", detail: `${who}\n此联系人将无法继续访问。已送达的消息无法收回。`, button: "撤销" }
    }
  }
}

export function pmLinkHandler(call: Call, confirm: (prompt: Prompt) => Promise<boolean>, withImportText?: (text: string, run: () => Promise<Snapshot>) => Promise<Snapshot>): Call & { importText(text: string): Promise<Snapshot> } {
  let confirming = false
  const run = async (command: Command, text?: string) => {
    // Background reads must not acquire the exclusive native consent slot.
    // They cannot supply a clipboard value or change an authorization.
    const exclusive = command.op !== "status" && command.op !== "sync"
    if (exclusive && confirming) throw new AgentApiError("unavailable", "请先完成当前的 Agent links 确认。", 0)
    if (exclusive) confirming = true
    try {
      const prompt = await consent(command, call)
      if (prompt && !await confirm(prompt)) throw new AgentApiError("not_granted", "已取消，未更改 Agent links。", 0)
      return text !== undefined && withImportText ? await withImportText(text, () => call(command)) : await call(command)
    } catch (error) {
      if (error instanceof AgentApiError) throw error
      // Never forward a child-process error (paths), a card, or clipboard contents.
      const message = command.op === "import" ? "未能添加。请检查剪贴板中的邀请是否有效、已过期或已使用。"
        : command.op === "configure" ? "无法应用网络设置。请核对中继地址、证书指纹和连接方式。"
        : "Agent links 暂不可用。请刷新后重试，若仍然失败，请检查 Flybots 安装是否完整。"
      throw new AgentApiError("unavailable", message, 0)
    } finally {
      if (exclusive) confirming = false
    }
  }
  return Object.assign((command: Command) => run(command), {
    importText: (text: string) => {
      if (!withImportText) throw new Error("pm_import_unavailable")
      return run({ op: "import" }, text)
    },
  })
}
