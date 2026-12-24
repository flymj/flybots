// The built-in input method (Aerie's standard IME): a document-level adapter drives pinyin or wubi over every text
// control, because the page itself cannot read the dictionary and the system IME is not available on every platform.
// It is on by default everywhere except macOS (which has its own), and the settings page can force it either way.
import { useCallback, useEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import {
  parseImeIndex,
  PinyinDictionary,
  PinyinScheme,
  SmartPinyinScheme,
  WubiScheme,
} from "../../../vendor/ime-core/src/index.ts"
import { editableTarget, WebImeAdapter } from "../ime/adapter.ts"
import { WebImeController, type WebImeSnapshot } from "../ime/controller.ts"
import { defaultTextInserter, type EditableTarget } from "../ime/insert-text.ts"
import { caretRect } from "../ime/caret-rect.ts"
import { placePanel, type PanelPlacement } from "../ime/panel-position.ts"
import { isSlashCommandContext } from "../ime/slash-policy.ts"
import { resolvePinyinFuzzy, subscribePinyinFuzzy } from "../ime/fuzzy-storage.ts"
import {
  openPinyinLearning,
  readPinyinLearningEnabled,
  resolveLearningStorage,
  type PinyinLearningBinding,
} from "../ime/learning-storage.ts"
import { resolveBuiltinImeEnabled, subscribeBuiltinImePreference } from "../ime/enabled-storage.ts"
import { readWebImeMode, writeWebImeMode } from "../ime/mode-storage.ts"
import { loadImeIndexText, loadPinyinDictionary } from "../ime/assets.ts"
import { BUILTIN_IME_PLAN, PINYIN_DICTIONARY_ID, type WebImeSchemeId } from "../ime/types.ts"

const INDEX_FORMAT: Record<WebImeSchemeId, { maxCodeLength: number; lastCodeCharCode: number }> = {
  wubi86: { maxCodeLength: 4, lastCodeCharCode: 121 },
  pinyin: { maxCodeLength: 24, lastCodeCharCode: 122 },
}

function schemeName(id: WebImeSchemeId | null | undefined): string {
  return id === "pinyin" ? "拼音" : id === "wubi86" ? "五笔" : "English"
}

/** The composer card extends below the textarea to the send row, so the hint uses that box when present. */
function imeAnchor(target: HTMLElement): HTMLElement {
  const anchor = target.closest("[data-ime-anchor]")
  return anchor instanceof HTMLElement ? anchor : target
}

/** `host` is where the hint and the candidate panel are drawn; a page whose theme is scoped to a class passes an element of it. */
export function BuiltinIme({ host = document.body }: { host?: HTMLElement }) {
  const [snapshot, setSnapshot] = useState<WebImeSnapshot | null>(null)
  const [placement, setPlacement] = useState<PanelPlacement | null>(null)
  const [hint, setHint] = useState<{ left: number; top: number } | null>(null)
  const [enabled, setEnabled] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const controllerRef = useRef<WebImeController | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)
  const editorRef = useRef<EditableTarget | null>(null)
  const dictionaryRef = useRef<PinyinDictionary | null>(null)
  const smartSchemeRef = useRef<SmartPinyinScheme | null>(null)
  const learningRef = useRef<PinyinLearningBinding | null>(null)
  const generationRef = useRef(0)

  /** Builds the smart pinyin scheme for the current learning choice; a stale build is dropped. */
  const installPinyin = useCallback(async (controller: WebImeController, dictionary: PinyinDictionary) => {
    const generation = ++generationRef.current
    const stale = () => generation !== generationRef.current
    const previous = learningRef.current
    learningRef.current = null
    await previous?.dispose()
    let binding: PinyinLearningBinding | null = null
    if (readPinyinLearningEnabled()) {
      binding = await openPinyinLearning(PINYIN_DICTIONARY_ID, resolveLearningStorage())
      if (stale()) {
        await binding.dispose()
        return
      }
    } else if (stale()) {
      return
    }
    learningRef.current = binding
    const scheme = new SmartPinyinScheme(dictionary, {
      fuzzy: resolvePinyinFuzzy(BUILTIN_IME_PLAN).join(","),
      ...(binding ? { learning: binding.store } : {}),
    })
    smartSchemeRef.current = scheme
    controller.setScheme(scheme)
  }, [])

  // One controller and one document adapter: enabling attaches, disabling detaches, and the mode is remembered per page.
  useEffect(() => {
    let armed = false
    let savedMode = ""
    const controller = new WebImeController({
      onChange: (next) => {
        setSnapshot(next)
        if (!armed) return
        const mode = JSON.stringify(controller.mode)
        if (mode !== savedMode) {
          savedMode = mode
          writeWebImeMode(controller.mode)
        }
      },
      shouldStartComposition: (text, caret) => !isSlashCommandContext(text, caret),
    })
    controllerRef.current = controller
    const adapter = new WebImeAdapter(document, controller, defaultTextInserter)
    const apply = () => {
      const want = resolveBuiltinImeEnabled()
      if (want && !armed) {
        adapter.attach()
        controller.arm(BUILTIN_IME_PLAN.schemes.map((scheme) => scheme.id), BUILTIN_IME_PLAN.startActive, readWebImeMode())
        armed = true
        savedMode = JSON.stringify(controller.mode)
      } else if (!want && armed) {
        adapter.detach()
        controller.disarm()
        armed = false
        setSnapshot(controller.snapshot())
      }
      setEnabled(want)
    }
    apply()
    const unsubscribePreference = subscribeBuiltinImePreference(apply)
    const unsubscribeFuzzy = subscribePinyinFuzzy(() => {
      const scheme = smartSchemeRef.current
      if (!scheme) return
      scheme.setFuzzyRules(resolvePinyinFuzzy(BUILTIN_IME_PLAN).join(","))
      controller.refresh()
    })
    return () => {
      unsubscribePreference()
      unsubscribeFuzzy()
      generationRef.current++
      const open = learningRef.current
      learningRef.current = null
      void open?.dispose()
      adapter.detach()
      controllerRef.current = null
    }
  }, [])

  // The dictionary loads when pinyin becomes active, so boot stays cheap while the adapter is off. A failed v2
  // dictionary falls back to the v1 text index; wubi always uses its index.
  useEffect(() => {
    const controller = controllerRef.current
    const schemeId = snapshot?.scheme
    if (!enabled || !controller || !schemeId || controller.hasScheme) return
    let cancelled = false
    void (async () => {
      try {
        if (schemeId === "pinyin") {
          try {
            const cached = dictionaryRef.current
            const dictionary = cached ?? PinyinDictionary.decode(await loadPinyinDictionary())
            if (cancelled) return
            dictionaryRef.current = dictionary
            await installPinyin(controller, dictionary)
          } catch {
            const index = parseImeIndex(await loadImeIndexText("pinyin-index"), INDEX_FORMAT.pinyin)
            if (!cancelled) controller.setScheme(new PinyinScheme(index))
          }
        } else {
          const index = parseImeIndex(await loadImeIndexText("wubi86-index"), INDEX_FORMAT.wubi86)
          if (!cancelled) controller.setScheme(new WubiScheme(index))
        }
        if (!cancelled) setFailure(null)
      } catch (error) {
        if (!cancelled) setFailure(error instanceof Error ? error.message : "The built-in input method could not load.")
      }
    })()
    return () => {
      cancelled = true
    }
  }, [enabled, snapshot?.scheme, installPinyin])

  const reposition = useCallback(() => {
    const panel = panelRef.current
    const target = editableTarget(document)
    if (!panel || !target || panel.offsetWidth < 1 || panel.offsetHeight < 1) return
    const viewport = {
      width: window.visualViewport?.width ?? window.innerWidth,
      height: window.visualViewport?.height ?? window.innerHeight,
    }
    const next = placePanel(caretRect(target), { width: panel.offsetWidth, height: panel.offsetHeight }, viewport)
    setPlacement((current) => current
      && current.left === next.left
      && current.top === next.top
      && current.bottom === next.bottom
      && current.maxHeight === next.maxHeight
      && current.above === next.above
      ? current
      : next)
  }, [])

  useEffect(() => {
    if (!snapshot?.composing) {
      setPlacement(null)
      return
    }
    let frame = 0
    const schedule = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(reposition)
    }
    schedule()
    window.addEventListener("resize", schedule)
    window.addEventListener("scroll", schedule, true)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener("resize", schedule)
      window.removeEventListener("scroll", schedule, true)
    }
  }, [snapshot?.composing, snapshot?.preedit, snapshot?.candidates.length, reposition])

  useEffect(() => {
    if (!enabled) {
      setHint(null)
      return
    }
    const place = () => {
      const target = editableTarget(document)
      if (!target) {
        if (document.activeElement?.closest("[data-ime-hint]")) return
        setHint(null)
        return
      }
      editorRef.current = target
      const rect = imeAnchor(target).getBoundingClientRect()
      const viewportHeight = window.visualViewport?.height ?? window.innerHeight
      const viewportWidth = window.visualViewport?.width ?? window.innerWidth
      // Beside the composer there is often no room below (it sits on the status line), so the hint flips above it.
      const top = rect.bottom + 26 > viewportHeight ? Math.max(4, rect.top - 26) : rect.bottom + 4
      const next = { left: Math.min(Math.max(4, rect.left), Math.max(4, viewportWidth - 240)), top }
      setHint((current) => current && current.left === next.left && current.top === next.top ? current : next)
    }
    place()
    document.addEventListener("focusin", place)
    window.addEventListener("resize", place)
    window.addEventListener("scroll", place, true)
    return () => {
      document.removeEventListener("focusin", place)
      window.removeEventListener("resize", place)
      window.removeEventListener("scroll", place, true)
    }
  }, [enabled])

  const changeMode = (action: "scheme" | "language") => {
    const editor = editorRef.current
    if (!editor?.isConnected) return
    editor.focus({ preventScroll: true })
    if (editableTarget(document) !== editor) return
    if (action === "scheme") controllerRef.current?.cycle()
    else controllerRef.current?.toggleLatin()
    editor.focus({ preventScroll: true })
  }

  const shortcut = enabled && hint ? createPortal(
    <div data-ime-hint="" role="group" aria-label="Built-in input method" className="ime-hint" style={{ left: hint.left, top: hint.top }}>
      <button type="button" aria-label="Switch input method" title="Switch input method · Ctrl+] / Ctrl+Shift+I" onMouseDown={(event) => event.preventDefault()} onClick={() => changeMode("scheme")}>
        {snapshot?.active ? schemeName(snapshot.scheme) : "输入法关闭"}
      </button>
      <span aria-hidden="true">·</span>
      <button type="button" aria-label="Switch Chinese/English" aria-pressed={Boolean(snapshot?.active && !snapshot.latin)} disabled={!snapshot?.active} title="Chinese/English · Shift / Ctrl+L" onMouseDown={(event) => event.preventDefault()} onClick={() => changeMode("language")}>
        {snapshot?.active ? (snapshot.latin ? "英" : "中") : "中/英"}
      </button>
      <span className="ime-hint-keys">{failure === null ? "Ctrl+] 方案 · Shift 中/英" : `输入法不可用：${failure}`}</span>
    </div>,
    host,
  ) : null

  const panel = snapshot?.active && !snapshot.latin && snapshot.composing ? createPortal(
    <div
      ref={panelRef}
      data-ime-panel=""
      className="ime-panel"
      style={{
        left: placement?.left ?? 0,
        ...(placement?.above ? { bottom: placement.bottom } : { top: placement?.top ?? 0 }),
        visibility: placement ? "visible" : "hidden",
        maxHeight: placement?.maxHeight,
      }}
    >
      <span className="ime-preedit">
        {snapshot.scheme === "pinyin" ? "拼音" : "五笔"}{" "}
        {snapshot.segmentedPreedit || (snapshot.committedText ? `${snapshot.committedText}'${snapshot.preedit}` : snapshot.preedit)}
      </span>
      <ol className="ime-candidates">
        {snapshot.candidates.map((candidate, index) => (
          <li key={`${candidate}-${index}`} className={index === snapshot.activeIndex ? "ime-candidate is-active" : "ime-candidate"}>
            {index + 1}. {candidate}
          </li>
        ))}
      </ol>
      {(snapshot.hasPreviousPage || snapshot.hasNextPage) && (
        <span className="ime-page">{snapshot.hasPreviousPage ? "↑" : ""}{snapshot.hasNextPage ? "↓" : ""}</span>
      )}
    </div>,
    host,
  ) : null

  return <>{shortcut}{panel}</>
}
