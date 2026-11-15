import type { SetupHint } from "../state/onboarding.ts"

/** The visible, dismissible sign that a conversation is in setup mode (design D8). "End setup" is the dismissal. */
export function SetupHintBar({ hint, onEnd }: { hint: SetupHint; onEnd(): void }) {
  return (
    <div className="setup-hint" role="status" aria-label="Setup mode">
      <span>{hint.text}</span>
      <button className="quiet" onClick={onEnd}>End setup</button>
      {hint.warning !== null && <p className="warn" role="alert">{hint.warning}</p>}
    </div>
  )
}

/** The one-click start of a setup conversation: nothing is sent until the owner clicks. */
export function SetupStart({ agentName, disabled, onStart }: { agentName: string | null; disabled: boolean; onStart(): void }) {
  return (
    <div className="card setup-start" role="group" aria-label="Start setup">
      <p className="card-text">{agentName ?? "Your new Agent"} is ready. Start setup and it will ask you a few questions, remember what you tell it, and then propose its own instructions for you to approve. Or just type your own first message.</p>
      <div className="choices"><button className="primary" disabled={disabled} onClick={onStart}>Start setup</button></div>
    </div>
  )
}
