import type { MarketplaceWords } from "../../agent-settings/marketplace-words.ts"

/** What the marketplace reports in English, said in Chinese. Anything not known here is shown as it came. */
const REASONS: ReadonlyArray<[RegExp, string]> = [
  [/different Vivarium revision/u, "引擎上的技能市场版本不同，请刷新后再试。"],
  [/does not expose the Vivarium marketplace/u, "当前引擎不支持技能市场，请检查引擎版本。"],
  [/could not refresh Vivarium/u, "引擎没有刷新到最新的技能市场，内容可能是旧的。"],
  [/Vivarium refresh failed/u, "没有刷新成功，现在显示的是上一次的内容。"],
  [/Could not confirm marketplace status/u, "没有读到安装情况，请检查连接后刷新。"],
  [/cannot be installed on this VoxLoom target/u, "当前引擎不能安装这个技能。"],
  [/binding needs attention/u, "已安装，但没有给 Agent 启用。请刷新后再启用一次。"],
  [/into your skill library/u, "已安装，所有 Agent 都能用。"],
  [/installed and enabled for this Agent/u, "已安装，并给这个 Agent 启用。"],
  [/reports package version \S+ installed\.$/u, "已安装。"],
]
const say = (text: string): string => REASONS.find(([pattern]) => pattern.test(text))?.[1] ?? text

export const MARKETPLACE_WORDS: MarketplaceWords = {
  search: "查找技能", submit: "查找", refresh: "刷新", busy: "正在读取技能市场…",
  searchFailed: "没有读到技能市场，请刷新重试。",
  applyFailed: "不确定有没有安装成功，请刷新后再看。",
  refreshFailed: "没有读到最新状态，请先刷新，再做别的改动。",
  none: "没有找到。换个名字或用途试试。",
  report: say,
  read: (_revision, at) => at === undefined ? "" : `更新于 ${new Date(at).toLocaleString("zh-CN", { dateStyle: "medium", timeStyle: "short" })}`,
  about: (entry) => [[`版本 ${entry.version}`,
    entry.installed === false ? "" : entry.installedVersion === undefined ? "" : entry.installedVersion === entry.version ? "已安装" : `已安装 ${entry.installedVersion}`,
    entry.packageId === entry.entryId ? "" : `来自 ${entry.packageId}`].filter(Boolean).join(" · ")],
  inPackage: (count) => `同一个包里有 ${count} 个技能`,
  components: (names) => `包含 ${names.join("、")}`,
  separator: "、",
  action: (action) => ({
    "Install and enable package": "安装并启用", "Install to skill library": "安装", "Update package": "更新",
    "Enable for this Agent": "给这个 Agent 启用", "Switch Agent skill version": "换成这个版本", "Import to Qoder and enable": "导入 Qoder 并启用",
  })[action],
}
