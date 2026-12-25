import { useState } from "react"
import type { AppStatus, BotView, SettingsView } from "../../shared/model.ts"
import { dataDirWarning, describeEngine } from "../state/engine-view.ts"
import { describeHostEnvironment } from "../state/host-env-view.ts"
import type { SaveSettings } from "./SettingsPage.tsx"
import { SaveLine, SettingsDetails, SettingsGroup, SettingsRow } from "./SettingsKit.tsx"
import { UpgradeBackups } from "./UpgradeBackups.tsx"

/** 引擎与备份: which engine this window talks to, what was copied before upgrades, and where its files are. */
export function EngineSettings({ status, bot, view, busy, save }: { status: AppStatus | null; bot: BotView | null; view: SettingsView; busy: boolean; save: SaveSettings }) {
  const engine = describeEngine(status, bot)
  const host = describeHostEnvironment(bot)
  const missing = engine.features?.filter((feature) => !feature.available).length ?? 0
  return <>
    <SettingsGroup title={engine.title} label="引擎">
      <SettingsRow title="VoxLoom" detail={engine.summary}>
        {engine.warnings.map((line) => <p className="note warn" key={line}>{line}</p>)}
      </SettingsRow>
      {(engine.lines.length > 0 || engine.features !== null) && <SettingsDetails title="引擎详情" detail={engine.features === null ? "数据目录和版本" : missing === 0 ? "数据目录、版本和支持的功能" : `有 ${missing} 项功能不可用`}>
        {engine.lines.length > 0 && <div className="settings-lines">{engine.lines.map((line) => <p key={line}>{line}</p>)}</div>}
        {engine.features !== null && <ul className="engine-features">{engine.features.map((feature) =>
          <li key={feature.label} className={feature.available ? undefined : "engine-feature-missing"}>
            <span aria-hidden="true">{feature.available ? "✓" : "–"}</span> {feature.label}{feature.available ? "" : "（不可用）"}
          </li>)}</ul>}
      </SettingsDetails>}
    </SettingsGroup>
    <UpgradeBackups />
    <SettingsGroup title="高级">
      <SettingsDetails title={host.title} detail={host.summary}>
        <div className="settings-lines">{host.detail !== undefined && <p>{host.detail}</p>}
          {host.tools.length > 0 && <ul className="host-tools">{host.tools.map((tool) => <li key={`${tool.id}:${tool.binary}`}><strong>{tool.cli}</strong> <code>{tool.binary}</code></li>)}</ul>}
          {host.detail === undefined && host.tools.length === 0 && <p>{host.summary}</p>}</div>
      </SettingsDetails>
      <EnginePaths status={status} view={view} busy={busy} save={save} />
    </SettingsGroup>
  </>
}

type Paths = { voxloomBin: string; dataDir: string; dwsBin: string }

/** Kept while the fold is closed: a half-typed path survives a look elsewhere. */
function EnginePaths({ status, view, busy, save }: { status: AppStatus | null; view: SettingsView; busy: boolean; save: SaveSettings }) {
  const packaged = status?.sidecar.bundled !== undefined && status.sidecar.remote === undefined
  const saved: Paths = { voxloomBin: view.voxloomBin ?? "", dataDir: view.dataDir ?? "", dwsBin: view.dwsBin ?? "" }
  const [draft, setDraft] = useState<Paths | null>(null)
  const paths = draft ?? saved
  const changed = draft !== null && (Object.keys(saved) as Array<keyof Paths>).some((key) => draft[key].trim() !== saved[key])
  const warning = dataDirWarning(paths.dataDir, packaged)
  const set = Object.values(saved).filter((path) => path !== "").length
  const field = (key: keyof Paths, name: string, placeholder: string) => <label className="field"><span>{name}</span>
    <input type="text" value={paths[key]} disabled={busy} placeholder={placeholder} autoComplete="off" spellCheck={false} onChange={(event) => setDraft({ ...paths, [key]: event.target.value })} /></label>
  return (
    <SettingsDetails title="自定义路径" detail={changed ? "有改动还没保存" : set > 0 ? `已设置 ${set} 项` : packaged ? "一般不用填，默认用自带的引擎" : "换用别的程序或数据目录"}>
      <form className="settings-form" aria-label="VoxLoom" onSubmit={(event) => {
        event.preventDefault()
        void save({ voxloomBin: paths.voxloomBin.trim() || null, dataDir: paths.dataDir.trim() || null, dwsBin: paths.dwsBin.trim() || null }, "已保存。重启 Flybots 后生效。").then((done) => { if (done) setDraft(null) })
      }}>
        {field("voxloomBin", "voxloom 程序", packaged ? "自带的 VoxLoom" : "PATH 里的 voxloom")}
        {packaged && paths.voxloomBin.trim() !== "" && <p className="note warn">换成别的程序后，Flybots 可能会连到电脑上已有的 VoxLoom。</p>}
        {field("dataDir", "数据目录", packaged ? "Flybots 自己的数据目录" : "VoxLoom 默认目录")}
        {warning !== null && <p className="note warn">{warning}</p>}
        {field("dwsBin", "dws 程序", "自动查找 PATH 里的 dws")}
        <p className="settings-item-detail">请填绝对路径，重启 Flybots 后生效。留空时会读取环境变量 FLYBOTS_VOXLOOM_BIN、FLYBOTS_VOXLOOM_DATA_DIR 和 FLYBOTS_DWS_BIN。</p>
        {changed && <SaveLine busy={busy} onDiscard={() => setDraft(null)} />}
      </form>
    </SettingsDetails>
  )
}
