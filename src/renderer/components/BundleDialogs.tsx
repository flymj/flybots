import type { useBundles } from "../hooks/use-bundles.ts"
import { useEffect, useRef, type ReactNode } from "react"
import type { BundleKnowledgeChoice, BundleMemoryChoice } from "../../shared/model.ts"
import { describeImported, describePlan, formatSize, INTEGRITY_LINE, KNOWLEDGE_OPTIONS, MEMORY_OPTIONS, NEVER_TRAVELS, type ExportAction, type ExportDialog, type ImportDialog } from "../state/bundles.ts"

/** A modal: Esc closes it unless `busy`; focus starts on the first control. */
export function Modal({ title, busy, onClose, children }: { title: string; busy: boolean; onClose(): void; children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => { root.current?.querySelector<HTMLElement>("input, button")?.focus() }, [])
  return (
    <div className="modal-backdrop" onKeyDown={(event) => { if (event.key === "Escape" && !busy) { event.stopPropagation(); onClose() } }}>
      <div className="modal card" role="dialog" aria-modal="true" aria-labelledby="modal-title" ref={root}>
        <h2 id="modal-title">{title}</h2>
        {children}
      </div>
    </div>
  )
}

export function ExportDialogView({ dialog, dispatch, onSave, onClose }: { dialog: ExportDialog; dispatch(action: ExportAction): void; onSave(): void; onClose(): void }) {
  const choosing = dialog.phase === "choose"
  const radios = <T extends string>(name: string, options: ReadonlyArray<{ value: T; label: string; sentence: string }>, value: T, pick: (next: T) => void) => (
    <fieldset className="choice-group" disabled={!choosing}>
      <legend className="visually-hidden">{name}</legend>
      {options.map((option) => (
        <label key={option.value} className="choice">
          <input type="radio" name={name} checked={value === option.value} onChange={() => pick(option.value)} />
          <span><strong>{option.label}</strong><span className="muted"> — {option.sentence}</span></span>
        </label>
      ))}
    </fieldset>
  )
  return (
    <Modal title={`Export “${dialog.agent.name}”`} busy={dialog.phase === "saving"} onClose={onClose}>
      {dialog.phase === "done" && dialog.saved !== null ? (
        <>
          <p role="status">Saved {dialog.saved.fileName} ({formatSize(dialog.saved.size)}).</p>
          <p className="muted">{INTEGRITY_LINE}</p>
          <div className="choices"><button className="primary" onClick={onClose}>Close</button></div>
        </>
      ) : (
        <>
          <p className="muted">Saves this Agent as one .vxagent file you can import on another machine.</p>
          <p className="card-title">Memory</p>
          {radios("Memory", MEMORY_OPTIONS, dialog.memory, (value: BundleMemoryChoice) => dispatch({ type: "memory", value }))}
          <p className="card-title">Knowledge</p>
          {radios("Knowledge", KNOWLEDGE_OPTIONS, dialog.knowledge, (value: BundleKnowledgeChoice) => dispatch({ type: "knowledge", value }))}
          <p className="muted">{NEVER_TRAVELS}</p>
          <p className="muted">{INTEGRITY_LINE}</p>
          {dialog.error !== null && <p className="note warn" role="alert">{dialog.error}</p>}
          <div className="choices">
            <button className="primary" disabled={!choosing} onClick={onSave}>{dialog.phase === "saving" ? "Saving…" : "Choose where to save…"}</button>
            <button disabled={dialog.phase === "saving"} onClick={onClose}>Cancel</button>
          </div>
        </>
      )}
    </Modal>
  )
}

export function ImportDialogView({ dialog, onConfirm, onClose, onAgain }: { dialog: ImportDialog; onConfirm(): void; onClose(): void; onAgain(): void }) {
  const busy = dialog.step === "picking" || dialog.step === "importing"
  return (
    <Modal title="Import Agent" busy={busy} onClose={onClose}>
      {dialog.step === "picking" && <p role="status">Choose a .vxagent file in the window that opened…</p>}
      {dialog.step === "plan" && dialog.file !== null && (
        <>
          <p className="muted">{dialog.file.fileName} · {formatSize(dialog.file.size)}</p>
          {dialog.notice !== null && <p className="note warn" role="alert">{dialog.notice}</p>}
          {describePlan(dialog.file.plan).map((section) => (
            <section key={section.title} className="plan-section">
              <p className="card-title">{section.title}</p>
              <ul>{section.lines.map((line, at) => <li key={at} className={line.tone === "warn" ? "warn" : undefined}>{line.text}</li>)}</ul>
            </section>
          ))}
          <div className="choices">
            <button className="primary" onClick={onConfirm}>Import</button>
            <button onClick={onClose}>Cancel</button>
          </div>
        </>
      )}
      {dialog.step === "importing" && <p role="status">Importing…</p>}
      {dialog.step === "done" && dialog.result !== null && (
        <>
          <ul>{describeImported(dialog.result).map((line, at) => <li key={at}>{line}</li>)}</ul>
          <div className="choices"><button className="primary" onClick={onClose}>Close</button></div>
        </>
      )}
      {dialog.step === "failed" && (
        <>
          <p className="note warn" role="alert">{dialog.error}</p>
          <div className="choices"><button onClick={onAgain}>Choose a file again…</button><button onClick={onClose}>Close</button></div>
        </>
      )}
    </Modal>
  )
}

/** Both dialogs, rendered from the hook's state (at most one is open). */
export function BundleDialogs({ bundles }: { bundles: ReturnType<typeof useBundles> }) {
  return (
    <>
      {bundles.exporting !== null && <ExportDialogView dialog={bundles.exporting} dispatch={bundles.dispatchExport} onSave={() => { void bundles.saveExport(bundles.exporting!) }} onClose={bundles.closeExport} />}
      {bundles.importing !== null && <ImportDialogView dialog={bundles.importing} onConfirm={() => { void bundles.confirmImport() }} onClose={bundles.closeImport} onAgain={() => { const botId = bundles.importing!.botId; bundles.closeImport(); void bundles.startImport(botId) }} />}
    </>
  )
}
