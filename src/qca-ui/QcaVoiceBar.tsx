// Compact, mobile-friendly realtime voice bar rendered above the composer
// in QCA, A2A, and PM-hub conversations.
import { useEffect, useRef, useState } from "react"
import { Icon } from "../shared/Icon.tsx"
import { callLength, spokenLines } from "../shared/voice-call-state.ts"
import type { QcaVoiceUi } from "./use-qca-voice.ts"

export function QcaVoiceBar({ voice, agentName }: { voice: QcaVoiceUi; agentName: string }) {
  const [now, setNow] = useState(() => Date.now())
  const wordsRef = useRef<HTMLDivElement>(null)
  const { call } = voice
  const lines = call === null ? [] : spokenLines(call)

  useEffect(() => {
    if (call?.phase !== "live") return
    const timer = setInterval(() => setNow(Date.now()), 1_000)
    return () => clearInterval(timer)
  }, [call?.phase])

  useEffect(() => {
    const box = wordsRef.current
    if (box !== null) box.scrollTop = box.scrollHeight
  }, [call?.lines])

  if (call === null) return null

  const ended = call.phase === "ended"
  const working = call.asks.at(-1)
  const elapsed = call.startedAt === null
    ? null
    : callLength((call.endedAt ?? Math.max(now, call.startedAt)) - call.startedAt)
  const stateText = ended
    ? "通话已结束"
    : call.phase === "connecting"
    ? "正在接通…"
    : working !== undefined
    ? `${agentName} 正在办：${working.text}`
    : call.muted
    ? "已静音"
    : "正在通话，直接说话"

  return (
    <section className={`qca-voice-bar${ended ? " is-ended" : ""}`} aria-label="Realtime voice">
      <div className="qca-voice-line">
        <span className="qca-voice-dot" data-phase={call.phase} aria-hidden="true" />
        <span className="qca-voice-state" role="status">{stateText}</span>
        {elapsed !== null && <span className="qca-voice-time">{elapsed}</span>}
        <div className="qca-voice-actions">
          {ended ? (
            <>
              <button type="button" className="qbtn" onClick={voice.configure} aria-label="Voice settings" title="Voice settings">
                <Icon name="settings" size={15} />
              </button>
              {lines.length > 0 && (
                <button type="button" className="qbtn primary" onClick={voice.keep}>
                  记录发给 Bot
                </button>
              )}
              <button type="button" className="qbtn" onClick={voice.dismiss}>关闭</button>
            </>
          ) : (
            <>
              {call.phase === "live" && (
                <button
                  type="button"
                  className="qbtn"
                  aria-pressed={call.muted}
                  aria-label={call.muted ? "Unmute" : "Mute"}
                  title={call.muted ? "取消静音" : "静音"}
                  onClick={() => voice.mute(!call.muted)}
                >
                  <Icon name={call.muted ? "mic-off" : "mic"} size={15} />
                </button>
              )}
              <button type="button" className="qbtn danger" onClick={voice.hangUp}>挂断</button>
            </>
          )}
        </div>
      </div>
      {call.label && <div className="qca-voice-model">{call.label}</div>}
      {call.notice !== null && <p className="qca-voice-notice" role="alert">{call.notice}</p>}
      {lines.length > 0 && (
        <div className="qca-voice-words" ref={wordsRef} tabIndex={0} role="log" aria-label="Call transcript">
          {lines.map(line => (
            <p key={`${line.who}/${line.id}`} data-who={line.who}>
              <b>{line.who === "user" ? "我" : agentName}</b>
              <span>{line.text}</span>
            </p>
          ))}
        </div>
      )}
    </section>
  )
}
