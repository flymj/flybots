import { useCallback, useEffect, useState } from "react"
import type { AgentView, BotView, ChangeView, LibrarySkillView } from "../../shared/model.ts"

interface Props {
  bot: BotView | null
  agents: AgentView[]
  onOpenConsole(): void
}

/** Library skills configuration page: view installed skills, install from Git/archive/SKILL.md, remove, or attach to an Agent. */
export function SkillsPage({ bot, agents, onOpenConsole }: Props) {
  const [skills, setSkills] = useState<LibrarySkillView[] | null>(null)
  const [unsupported, setUnsupported] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null)

  const [source, setSource] = useState("")
  const [subdirectory, setSubdirectory] = useState("")
  const [ref, setRef] = useState("")
  const [force, setForce] = useState(false)
  const [pendingInstall, setPendingInstall] = useState<ChangeView | null>(null)

  const ownedAgents = agents.filter((a) => a.owned)
  const [targetRef, setTargetRef] = useState("")
  const [selectedSkills, setSelectedSkills] = useState<string[]>([])

  const botId = bot?.kind === "voxloom" ? bot.id : null

  const refresh = useCallback(async () => {
    if (botId === null) return
    setError(null)
    const r = await window.flybots.librarySkills(botId)
    if (!r.ok) { setError(`${r.error.message} (${r.error.code})`); return }
    if (r.value.status === "unsupported") { setUnsupported(r.value.reason); setSkills([]); return }
    setUnsupported(null)
    setSkills(r.value.skills)
  }, [botId])

  useEffect(() => { void refresh() }, [refresh])
  useEffect(() => {
    if (ownedAgents.length > 0 && !ownedAgents.some((a) => a.ref === targetRef)) {
      setTargetRef(ownedAgents[0]!.ref)
    }
  }, [ownedAgents, targetRef])

  const install = async (): Promise<void> => {
    if (botId === null || source.trim() === "") return
    setBusy(true); setError(null); setNotice(null); setPendingInstall(null)
    const r = await window.flybots.installSkill({
      botId,
      source: source.trim(),
      ...(subdirectory.trim() === "" ? {} : { subdirectory: subdirectory.trim() }),
      ...(ref.trim() === "" ? {} : { ref: ref.trim() }),
      ...(force ? { force: true } : {}),
    })
    setBusy(false)
    if (!r.ok) { setError(`${r.error.message} (${r.error.code})`); return }
    if (r.value.status === "applied") {
      setSource(""); setSubdirectory(""); setRef(""); setForce(false)
      setNotice("Skill installed into your library.")
      await refresh()
      return
    }
    setPendingInstall(r.value.change)
  }

  const decideInstall = async (decision: "approve" | "reject"): Promise<void> => {
    if (botId === null || pendingInstall === null) return
    setBusy(true); setError(null)
    const r = await window.flybots.decideChange(botId, pendingInstall.changeId, { decision, digest: pendingInstall.digest })
    setBusy(false)
    if (!r.ok) { setError(`${r.error.message} (${r.error.code})`); return }
    if (r.value.status === "refreshed") {
      setPendingInstall(r.value.change)
      setError("The proposal changed while waiting; review the updated details.")
      return
    }
    setPendingInstall(null)
    if (decision === "approve") {
      setSource(""); setSubdirectory(""); setRef(""); setForce(false)
      setNotice("Skill installed into your library.")
      await refresh()
    } else {
      setNotice("Skill installation cancelled.")
    }
  }

  const remove = async (name: string): Promise<void> => {
    if (botId === null) return
    setConfirmRemove(null); setBusy(true); setError(null); setNotice(null)
    const r = await window.flybots.removeSkill(botId, name)
    setBusy(false)
    if (!r.ok) { setError(`${r.error.message} (${r.error.code})`); return }
    setSelectedSkills((prev) => prev.filter((s) => s !== name))
    setNotice(`Removed “${name}” from your skill library.`)
    await refresh()
  }

  const attach = async (): Promise<void> => {
    if (botId === null || targetRef === "" || selectedSkills.length === 0) return
    setBusy(true); setError(null); setNotice(null)
    const r = await window.flybots.attachSkills(botId, targetRef, selectedSkills)
    setBusy(false)
    if (!r.ok) { setError(`${r.error.message} (${r.error.code})`); return }
    if (r.value.status === "done") {
      setNotice(`Attached ${r.value.attached.join(", ")} to ${r.value.agent.name}.`)
      setSelectedSkills([])
    } else if (r.value.status === "half") {
      setError(r.value.reason === "failed" ? r.value.error.message : "The skill library changed while attaching; please try again.")
    }
  }

  if (bot === null || bot.kind !== "voxloom") {
    return (
      <div className="page">
        <h1>Skills</h1>
        <p className="muted">Select a VoxLoom bot in the left panel to configure its skill library.</p>
      </div>
    )
  }

  return (
    <div className="page">
      <h1>Skills</h1>
      <p className="muted">Skills in {bot.name}’s account library. Any owned Agent can be given these skills.</p>
      {error !== null && <p className="note warn" role="alert">{error}</p>}
      {notice !== null && <p className="note" role="status">{notice}</p>}
      {unsupported !== null && <p className="note warn" role="status">{unsupported}</p>}

      <form className="card form" onSubmit={(event) => { event.preventDefault(); void install() }} aria-label="Install skill">
        <p className="card-title">Install skill into library</p>
        <label className="field">
          <span>Source URL</span>
          <input type="text" value={source} disabled={busy} placeholder="https://github.com/org/repo or raw SKILL.md / .zip URL" autoComplete="off" spellCheck={false} onChange={(e) => setSource(e.target.value)} />
        </label>
        <label className="field">
          <span>Subdirectory (optional)</span>
          <input type="text" value={subdirectory} disabled={busy} placeholder="skills/my-skill" autoComplete="off" spellCheck={false} onChange={(e) => setSubdirectory(e.target.value)} />
        </label>
        <label className="field">
          <span>Git ref (optional)</span>
          <input type="text" value={ref} disabled={busy} placeholder="main" autoComplete="off" spellCheck={false} onChange={(e) => setRef(e.target.value)} />
        </label>
        <label className="toggle">
          <input type="checkbox" checked={force} disabled={busy} onChange={(e) => setForce(e.target.checked)} />
          <span>Replace an existing skill with the same name</span>
        </label>
        <div className="choices">
          <button type="submit" className="primary" disabled={busy || source.trim() === ""}>Inspect &amp; install…</button>
          <button type="button" onClick={() => { void refresh() }} disabled={busy}>Refresh</button>
          <button type="button" className="quiet" onClick={onOpenConsole}>Open VoxLoom Console</button>
        </div>
      </form>

      {pendingInstall !== null && (
        <section className="card change change-confirm" aria-label="Confirm skill installation">
          <p className="card-title">Confirm skill installation</p>
          <p className="card-text">{pendingInstall.summary}</p>
          {pendingInstall.items.length > 0 && (
            <ul className="bot-list">
              {pendingInstall.items.map((item, index) => (
                <li key={index} className="muted">
                  <strong>{item.label}</strong>: {item.after ?? item.text ?? ""}
                </li>
              ))}
            </ul>
          )}
          <div className="choices">
            <button className="primary" disabled={busy} onClick={() => { void decideInstall("approve") }}>Approve &amp; install</button>
            <button disabled={busy} onClick={() => { void decideInstall("reject") }}>Cancel</button>
          </div>
        </section>
      )}

      <section className="card" aria-label="Installed skills">
        <p className="card-title">Installed library skills</p>
        {skills === null && <p className="muted">Loading skills…</p>}
        {skills !== null && skills.length === 0 && unsupported === null && (
          <p className="muted">No skills in your library yet. Install one above, or ask an Agent in chat to install one.</p>
        )}
        {skills !== null && skills.length > 0 && (
          <ul className="bot-list">
            {skills.map((skill) => (
              <li className="card" key={skill.name}>
                <p className="card-title">
                  {skill.name}
                  <span className={`chip ${skill.level === "high" ? "chip-bad" : ""}`}>{skill.level}</span>
                </p>
                {skill.description !== "" && <p className="muted">{skill.description}</p>}
                <div className="choices">
                  {confirmRemove === skill.name ? (
                    <>
                      <span className="muted">Remove {skill.name}? Agents that already have it keep their copy.</span>
                      <button className="danger" disabled={busy} onClick={() => { void remove(skill.name) }}>Yes, remove</button>
                      <button disabled={busy} onClick={() => setConfirmRemove(null)}>Cancel</button>
                    </>
                  ) : (
                    <button disabled={busy} onClick={() => setConfirmRemove(skill.name)}>Remove</button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {ownedAgents.length > 0 && skills !== null && skills.length > 0 && (
        <section className="card form" aria-label="Attach skills to an Agent">
          <p className="card-title">Attach skills to an Agent</p>
          <label className="field">
            <span>Agent</span>
            <select value={targetRef} disabled={busy} onChange={(e) => setTargetRef(e.target.value)}>
              {ownedAgents.map((a) => <option key={a.ref} value={a.ref}>{a.name}</option>)}
            </select>
          </label>
          <div className="choices">
            {skills.map((skill) => {
              const checked = selectedSkills.includes(skill.name)
              return (
                <label key={skill.name} className="toggle">
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={busy}
                    onChange={(e) => setSelectedSkills((prev) => e.target.checked ? [...prev, skill.name] : prev.filter((s) => s !== skill.name))}
                  />
                  <span>{skill.name}</span>
                </label>
              )
            })}
          </div>
          <div className="choices">
            <button className="primary" disabled={busy || targetRef === "" || selectedSkills.length === 0} onClick={() => { void attach() }}>
              Attach selected skills
            </button>
          </div>
        </section>
      )}
    </div>
  )
}
