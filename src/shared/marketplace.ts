export type MarketplaceTarget = { botId: string; ref: string } | { qcaBotId: string }

export interface MarketplaceSearchInput {
  target: MarketplaceTarget
  query: string
  refresh?: boolean
}

export interface MarketplaceSelection {
  target: MarketplaceTarget
  revision: string
  packageId: string
  entryId: string
  enable: boolean
  importIntoQca?: boolean
}

export interface MarketplaceEntryView {
  packageId: string
  entryId: string
  kind: string
  description: string
  components?: string[]
  packageEntries?: string[]
  upstreamRevision?: string
  installed?: boolean
  version: string
  installedVersion?: string
  enabled?: boolean
  reason?: string
  action?: "Install and enable package" | "Install to skill library" | "Update package" | "Enable for this Agent" | "Switch Agent skill version" | "Import to Qoder and enable"
}

export interface MarketplaceSearchView {
  revision: string
  entries: MarketplaceEntryView[]
  readAt?: string
  syncWarning?: string
  targetWarning?: string
}

export interface MarketplaceApplyView {
  message: string
}
