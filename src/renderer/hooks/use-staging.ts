// Files waiting in a composer's current visit. The page keeps only handles and display information.
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react"
import type { StagedView } from "../../shared/attachments.ts"
import { emptyStaging, progressReducer, type ProgressMap } from "../state/attachments.ts"
import { StagingOwnership, StagingSession } from "../state/staging-session.ts"

export interface Staging {
  staged: StagedView[]
  problems: string[]
  busy: boolean
  progress: ProgressMap
  choose(): Promise<void>
  paste(): Promise<void>
  drop(files: ReadonlyArray<{ readonly name: string }>): Promise<void>
  remove(handle: string): void
  setPrivate(handle: string, value: boolean): void
  dismissProblems(): void
  submit(files: readonly StagedView[], deliver: () => Promise<boolean>): Promise<boolean>
}

const ownership = new StagingOwnership()
const noExclusions: ReadonlySet<string> = new Set()
const subscribeEmpty = () => () => {}
const readEmpty = () => emptyStaging

/** `scope`: `group:<groupId>` or `run:<conversationId>`. Group timeline retries already own their files. */
export function useStaging(scope: string | null, excluded?: ReadonlySet<string>): Staging {
  const [session, setSession] = useState<StagingSession | null>(null)
  const [progress, setProgress] = useState<ProgressMap>({})
  const exclusions = useRef(excluded)
  exclusions.current = excluded

  useEffect(() => window.flybots.onAttachProgress((view) => setProgress((map) => progressReducer(map, view))), [])
  useLayoutEffect(() => {
    if (scope === null) { setSession(null); return }
    const opened = new StagingSession(scope, window.flybots, ownership, () => exclusions.current ?? noExclusions)
    setSession(opened)
    void opened.load()
    return () => opened.close()
  }, [scope])

  const live = session?.scope === scope ? session : null
  const state = useSyncExternalStore(live?.subscribe ?? subscribeEmpty, live?.snapshot ?? readEmpty, readEmpty)
  return {
    staged: excluded === undefined ? state.staged : state.staged.filter(file => !excluded.has(file.handle)),
    problems: state.problems,
    busy: state.busy,
    progress,
    choose: async () => live?.stage((scope) => window.flybots.attachChoose(scope)),
    paste: async () => live?.stage((scope) => window.flybots.attachPaste(scope)),
    drop: async (files) => live?.stage((scope) => window.flybots.attachDrop(scope, files)),
    remove: (handle) => live?.remove(handle),
    setPrivate: (handle, value) => { void live?.setPrivate(handle, value) },
    dismissProblems: () => live?.dismissProblems(),
    submit: (files, deliver) => live?.submit(files, deliver) ?? Promise.resolve(false),
  }
}
