import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { Icon } from "../../shared/Icon.tsx"
import { engineWords } from "../../shared/engine-words.ts"
import type { A2aPublishOutcome, A2aShareFrame } from "../../shared/model.ts"
import { paintShareQr, type ShareQrPixels } from "../state/a2a-share-qr.ts"
import { Modal } from "./BundleDialogs.tsx"

export type A2aShareMetadata = Extract<A2aPublishOutcome, { status: "ready" }>

interface Props {
  share: A2aShareMetadata | null
  onClose(): void
  onOpenContacts?: (() => void) | undefined
  onRotate?: (() => void) | undefined
}

/** The main process keeps the scoped credential. Only an opaque handle, a
 * short fingerprint and pre-rendered QR pixels reach this dialog. */
export function A2aShareDialog({ share, onClose, onOpenContacts, onRotate }: Props) {
  return share === null ? null : <OpenShare key={share.handle} share={share} onClose={onClose} onOpenContacts={onOpenContacts} onRotate={onRotate} />
}

function OpenShare({ share, onClose, onOpenContacts, onRotate }: Props & { share: A2aShareMetadata }) {
  const [pending, setPending] = useState<"label" | "copy" | "save" | "contacts" | null>(null)
  const busy = pending !== null
  const [label, setLabel] = useState("")
  const [savedLabel, setSavedLabel] = useState("")
  const [feedback, setFeedback] = useState<{ warn?: true; text: string } | null>(null)
  const [labelFeedback, setLabelFeedback] = useState<{ warn?: true; text: string } | null>(null)
  const [contactError, setContactError] = useState("")
  const [frame, setFrame] = useState<A2aShareFrame>(share)
  const [problem, setProblem] = useState<{ ended: boolean; message: string } | null>(null)
  const available = frame.online && problem === null
  const qrPixels = available ? frame.qrPixels ?? null : null
  const qrRef = useRef<HTMLCanvasElement>(null)
  const [failedPixels, setFailedPixels] = useState<ShareQrPixels | null>(null)
  const [large, setLarge] = useState(false)

  useEffect(() => {
    let closed = false
    let checking = false
    let revision = share.revision
    const refresh = async (): Promise<void> => {
      if (closed || checking) return
      checking = true
      window.clearTimeout(timer)
      const result = await window.flybots.refreshA2aShare(share.handle, revision)
      checking = false
      if (closed) return
      if (!result.ok) {
        const ended = result.error.code === "not_found"
        setProblem({ ended, message: engineWords(result.error.message) })
        setFeedback(null)
        if (ended) { closed = true; return }
      } else {
        setProblem(null)
        if (result.value !== null) {
          revision = result.value.revision
          setFrame(result.value)
          setFeedback(share.automatic && result.value.online
            ? { text: "地址已更新。如需再次分享，请重新复制或保存。" }
            : null)
        }
      }
      timer = window.setTimeout(refresh, 2_000)
    }
    let timer = window.setTimeout(refresh, 2_000)
    // A wake or a network transition can precede the next timer. Only main
    // can decide if the LAN address is usable, even when the OS says offline.
    window.addEventListener("online", refresh)
    window.addEventListener("offline", refresh)
    window.addEventListener("focus", refresh)
    return () => {
      closed = true
      window.clearTimeout(timer)
      window.removeEventListener("online", refresh)
      window.removeEventListener("offline", refresh)
      window.removeEventListener("focus", refresh)
    }
  }, [share.handle, share.revision, share.automatic])

  useLayoutEffect(() => {
    if (qrRef.current !== null && qrPixels !== null && !paintShareQr(qrRef.current, qrPixels)) setFailedPixels(qrPixels)
  }, [qrPixels])
  const qrAvailable = qrPixels !== null && failedPixels !== qrPixels

  const saveLabel = async (): Promise<void> => {
    const next = label.trim()
    if (busy || problem?.ended || share.tokenId === undefined || next === savedLabel) return
    setPending("label"); setLabelFeedback(null)
    const r = await window.flybots.updateA2aInvite("voxloom", share.tokenId, { label: next === "" ? null : next })
    setPending(null)
    if (r.ok) {
      setLabel(r.value.label ?? "")
      setSavedLabel(r.value.label ?? "")
      setLabelFeedback({ text: r.value.label === null ? "已清除备注。" : "已保存备注。" })
    } else setLabelFeedback({ warn: true, text: engineWords(r.error.message) })
  }

  const copyConnection = async (): Promise<void> => {
    if (busy || !available) return
    setPending("copy"); setFeedback(null)
    const r = await window.flybots.copyA2aShare(share.handle)
    setPending(null)
    setFeedback(r.ok ? { text: "已复制。请私下发送给受邀人。" } : { warn: true, text: engineWords(r.error.message) })
  }

  const saveFile = async (): Promise<void> => {
    if (busy || !available) return
    setPending("save"); setFeedback(null)
    const r = await window.flybots.saveA2aShareFile(share.handle)
    setPending(null)
    if (!r.ok) setFeedback({ warn: true, text: engineWords(r.error.message) })
    else if (r.value.saved) setFeedback({ text: `已保存为 ${r.value.fileName}。` })
  }

  const close = (): void => {
    if (busy) return
    void window.flybots.cancelA2aShare(share.handle)
    onClose()
  }
  const switchToContacts = async (): Promise<void> => {
    if (!onOpenContacts || busy) return
    setPending("contacts"); setContactError("")
    const result = await window.flybots.cancelA2aShare(share.handle)
    if (!result.ok && result.error.code !== "not_found") {
      setPending(null)
      setContactError(engineWords(result.error.message))
      return
    }
    onClose()
    onOpenContacts()
  }

  const expires = new Date(share.expiresAt)
  return (
    <Modal title={`分享「${share.agentName}」`} busy={busy} onClose={close}>
      <div className="transfer-pane transfer-share">
        <div className="transfer-line">
          <span role="status" className="transfer-state" data-available={available}>
            {available ? "可分享" : problem?.ended ? "分享窗口已失效" : problem ? "暂时不可用" : "等待网络恢复"}
          </span>
          <span>{share.p2p ? "可重复使用 · 导入后立即可用，无需二次同意" : share.automatic ? "局域网直连 · 地址自动更新" : "A2A 直连 · 固定地址"}</span>
        </div>
        <div className="transfer-share-body" data-large={large && qrAvailable}>
          {qrAvailable ? (
            <button type="button" className="transfer-qr" aria-label={large ? "缩小二维码" : "放大二维码"}
              aria-pressed={large} disabled={busy} onClick={() => setLarge(value => !value)}>
              <canvas ref={qrRef} role="img" aria-label="A2A 连接二维码" />
              <span><Icon name={large ? "zoom-out" : "zoom-in"} size={15} />{large ? "缩小二维码" : "放大二维码"}</span>
            </button>
          ) : (
            <div className="transfer-qr-empty">
              <Icon name={available ? "scan" : "network"} size={27} />
              {available
                ? <p role="status">二维码暂时无法显示。请复制连接或保存文件。</p>
                : <div role="alert">
                    <p>{problem?.ended ? "请关闭窗口，重新分享这个 Agent。" : problem ? "暂时无法刷新，正在重试。" : "当前设备离线。请检查网络和本机 VoxLoom，恢复后会自动更新。"}</p>
                    {problem && <p>{problem.message}</p>}
                  </div>}
            </div>
          )}
          <div className="transfer-share-actions">
            <p>{qrAvailable ? "用手机端 Flybots 扫码，或将连接发给对方在电脑上导入。" : "对方可以在 Flybots 中粘贴连接或打开分享文件。"}</p>
            <button type="button" className="primary transfer-action" disabled={busy || !available} onClick={() => { void copyConnection() }}>
              <Icon name="copy" size={16} />{pending === "copy" ? "正在复制…" : share.p2p ? "复制 Agent 名片" : "复制连接"}
            </button>
            {share.p2p && onRotate && (
              <button type="button" className="transfer-action" disabled={busy || !available} onClick={onRotate}>
                <Icon name="refresh" size={16} />重置名片
              </button>
            )}
            {!share.p2p && <button type="button" className="transfer-action" disabled={busy || !available} onClick={() => { void saveFile() }}>
              <Icon name="download" size={16} />{pending === "save" ? "正在保存…" : "保存 .a2a.json 文件…"}
            </button>}
            <p className="transfer-expiry"><Icon name="clock" size={15} />授权有效至
              <time dateTime={expires.toISOString()}>{expires.toLocaleString("zh-CN", { dateStyle: "medium", timeStyle: "short" })}</time>
            </p>
            {available && feedback && <p className="transfer-feedback" role={feedback.warn ? "alert" : "status"}>{feedback.text}</p>}
          </div>
        </div>
        <p className="transfer-caution">二维码、连接和文件都含有访问密钥。持有者可调用这个 Agent，请仅分享给可信的人。</p>
        <details className="transfer-details">
          <summary>{share.p2p ? "备注与有效期" : share.tokenId ? "授权备注与证书指纹" : "授权详情与证书指纹"}</summary>
          <div className="transfer-fields">
            {!share.p2p && <p>请与接收方核对证书指纹 <code>{share.pinFingerprint}</code></p>}
            {share.tokenId && (
              <form className="transfer-label" onSubmit={event => { event.preventDefault(); void saveLabel() }}>
                <input type="text" aria-label="授权备注" placeholder="备注受邀人，便于管理授权" autoComplete="off" maxLength={64}
                  value={label} disabled={busy || problem?.ended} onChange={event => { setLabel(event.target.value); setLabelFeedback(null) }} />
                <button type="submit" disabled={busy || problem?.ended || label.trim() === savedLabel}>
                  {pending === "label" ? "保存中…" : savedLabel && !label.trim() ? "清除备注" : "保存备注"}
                </button>
                {labelFeedback && <p className="transfer-feedback" role={labelFeedback.warn ? "alert" : "status"}>{labelFeedback.text}</p>}
              </form>
            )}
            <p className="muted">{share.p2p ? "关闭窗口后名片仍有效；点「重置名片」可立即作废旧名片。" : "关闭窗口后，已发出的授权仍然有效。可在网络设置中管理自动唤醒或撤销授权。"}</p>
          </div>
        </details>
        {contactError && <p className="transfer-feedback" role="alert">未能关闭当前分享，请重试。{contactError}</p>}
        <div className="transfer-footer">
          {!share.p2p && (onOpenContacts
            ? <button type="button" className="transfer-link" disabled={busy} onClick={() => { void switchToContacts() }}>
                <Icon name="users" size={16} />跨网访问，前往联系人授权
              </button>
            : <span className="muted">跨网访问请在联系人中配对并授权。</span>)}
          <button type="button" disabled={busy} onClick={close}>关闭</button>
        </div>
      </div>
    </Modal>
  )
}
