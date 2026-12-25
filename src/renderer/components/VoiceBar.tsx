import { useEffect, useRef } from "react"
import { Icon } from "../../shared/Icon.tsx"
import type { VoiceUi } from "../hooks/use-voice-call.ts"
import { useNow } from "../hooks/use-now.ts"
import { callLength, spokenLines } from "../state/voice-call.ts"

/** The voice call of this conversation, above the composer: how it is going, the last words, mute and hang up. */
export function VoiceBar({ voice, agentName }: { voice: VoiceUi; agentName: string }) {
  const now = useNow()
  const words = useRef<HTMLDivElement>(null)
  const { call } = voice
  const lines = call === null ? [] : spokenLines(call)
  useEffect(() => { const box = words.current; if (box !== null) box.scrollTop = box.scrollHeight }, [call?.lines])
  if (call === null) return null
  const ended = call.phase === "ended"
  const working = call.asks.at(-1)
  const length = call.startedAt === null ? null : callLength((call.endedAt ?? Math.max(now, call.startedAt)) - call.startedAt)
  const state = ended ? "通话已结束" : call.phase === "connecting" ? "正在接通…" : working !== undefined ? `${agentName} 正在办：${working.text}` : call.muted ? "已静音" : "正在通话，直接说话就行"
  return (
    <section className={`voice-bar${ended ? " is-ended" : ""}`} aria-label="语音通话">
      <div className="voice-line">
        <span className="voice-dot" data-phase={call.phase} aria-hidden="true" />
        <span className="voice-state" role="status">{state}</span>
        {length !== null && <span className="voice-time">{length}</span>}
        <span className="voice-model" title={call.label}>{call.label}</span>
        {ended
          ? <>
              {lines.length > 0 && <button type="button" onClick={voice.keep} title={`把这次通话的文字记录发给 ${agentName}`}>记录发给 Agent</button>}
              <button type="button" onClick={voice.dismiss}>关闭</button>
            </>
          : <>
              {call.phase === "live" && <button type="button" className="voice-button" aria-pressed={call.muted} aria-label="静音" title={call.muted ? "取消静音" : "静音"} onClick={() => voice.mute(!call.muted)}><Icon name={call.muted ? "mic-off" : "mic"} size={16} /></button>}
              <button type="button" className="danger" onClick={voice.hangUp}>挂断</button>
            </>}
      </div>
      {call.notice !== null && <p className="note warn" role="alert">{call.notice}</p>}
      {lines.length > 0 && <div className="voice-words" ref={words} tabIndex={0} role="log" aria-label="通话文字">
        {lines.map((line) => <p key={`${line.who}/${line.id}`} data-who={line.who}><b>{line.who === "user" ? "我" : agentName}</b>{line.text}</p>)}
      </div>}
    </section>
  )
}
