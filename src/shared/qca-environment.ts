import type { QcaRegion } from "../qca-ui/model.ts"

/** Fixed package presets. Environment creation never accepts shell text. */
export type QcaEnvironmentDraft = {
  name: string
  git: boolean
  cursorOrigin: boolean
}

export type QcaEnvironmentCreate = QcaEnvironmentDraft & {
  region: QcaRegion
  submission: string
}

export type QcaEnvironmentView = { id: string; name: string }
