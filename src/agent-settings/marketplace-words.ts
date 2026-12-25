import type { MarketplaceEntryView } from "../shared/marketplace.ts"

type Action = NonNullable<MarketplaceEntryView["action"]>
/** The texts of the marketplace: the Qoder window is in English, the settings are in Chinese. */
export interface MarketplaceWords {
  title?: string
  search: string
  submit: string
  refresh: string
  busy: string
  searchFailed: string
  applyFailed: string
  refreshFailed: string
  none: string
  /** What the marketplace itself reported: a result, a warning or a reason. */
  report(text: string): string
  read(revision: string, at: string | undefined): string
  about(entry: MarketplaceEntryView): string[]
  inPackage(count: number): string
  components(names: readonly string[]): string
  separator: string
  action(action: Action): string
}
