import type { Welcome } from "../state/welcome.ts"

/** The first-run card (state/welcome.ts): add a model provider, and where the rest of VoxLoom is. */
export function WelcomeCard({ welcome, onAddModel, onOpenConsole }: { welcome: Welcome; onAddModel?: (() => void) | undefined; onOpenConsole(): void }) {
  const button = welcome.addModel && onAddModel !== undefined
  return (
    <section className="card welcome" aria-label={welcome.title}>
      <h2>{welcome.title}</h2>
      <p className="card-text">{welcome.text}</p>
      {button && <div className="choices"><button className="primary" onClick={onAddModel}>Add a model provider…</button></div>}
      <details className="welcome-terminal" open={!button}>
        <summary>{button ? "Or add it in a terminal" : "In a terminal"}</summary>
        <pre className="command">{welcome.command}</pre>
      </details>
      <p className="muted">Then your first bot is ready to talk to, and you can create more from the + next to VoxLoom. Everything else VoxLoom can do (knowledge, schedules, channels, sharing) is in its Console.</p>
      {welcome.console && <div className="choices"><button className="quiet" onClick={onOpenConsole}>Open the VoxLoom Console</button></div>}
    </section>
  )
}
