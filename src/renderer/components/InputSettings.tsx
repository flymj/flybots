import { useState } from "react"
import type { SettingsView } from "../../shared/model.ts"
import { readBuiltinImePreference, resolveBuiltinImeEnabled, writeBuiltinImePreference, type BuiltinImePreference } from "../ime/enabled-storage.ts"
import type { SaveSettings } from "./SettingsPage.tsx"
import { SettingsChoices, SettingsGroup, SettingsRow } from "./SettingsKit.tsx"

const IME_CHOICES: ReadonlyArray<{ value: BuiltinImePreference; label: string; detail: string }> = [
  { value: "auto", label: "自动", detail: "macOS 用系统输入法，其他系统用内置的拼音和五笔。" },
  { value: "on", label: "一直开启", detail: "在 Flybots 里总是用内置的拼音和五笔。" },
  { value: "off", label: "关闭", detail: "总是用系统输入法。" },
]

/** 输入与快捷键: the shortcut that opens quick ask, and the input method Flybots brings. */
export function InputSettings({ view, busy, save }: { view: SettingsView; busy: boolean; save: SaveSettings }) {
  const [typed, setTyped] = useState<string | null>(null)
  const [preference, setPreference] = useState<BuiltinImePreference>(() => readBuiltinImePreference())
  const { accelerator, state } = view.shortcut
  const shortcut = typed ?? accelerator
  const active = state === "registered"
  const keep = async (next: string): Promise<void> => {
    if (await save({ shortcut: next }, next === "" ? "快捷键已关闭。" : "快捷键已生效。")) setTyped(null)
  }
  return <>
    <form aria-label="快速提问快捷键" onSubmit={(event) => { event.preventDefault(); void keep(shortcut.trim()) }}>
      <SettingsGroup title="快速提问" hint="在任何应用里按下快捷键，就能弹出一个小窗口向 Agent 提问。">
        <SettingsRow title="快捷键" detail={active ? `正在使用 ${accelerator}` : "现在没有启用"} control={<>
          <input type="text" className="settings-key-input" aria-label="快捷键" value={shortcut} disabled={busy} placeholder={view.defaultShortcut} autoComplete="off" spellCheck={false} onChange={(event) => setTyped(event.target.value)} />
          <button type="submit" className="primary" disabled={busy || shortcut.trim() === "" || (active && shortcut.trim() === accelerator)}>保存</button>
          {shortcut.trim() !== view.defaultShortcut && <button type="button" disabled={busy} onClick={() => setTyped(view.defaultShortcut)}>用默认的</button>}
          {active && <button type="button" disabled={busy} onClick={() => { void keep("") }}>关闭</button>}
        </>} />
      </SettingsGroup>
    </form>
    <SettingsGroup title="内置输入法" hint={`拼音和五笔现在是${resolveBuiltinImeEnabled() ? "开启" : "关闭"}的。`}>
      <SettingsChoices label="内置输入法" name="builtin-ime" value={preference} options={IME_CHOICES} onChange={(next) => { writeBuiltinImePreference(next); setPreference(next) }} />
    </SettingsGroup>
    <SettingsGroup title="输入法按键">
      <SettingsRow title="切换拼音和五笔" control={<span><kbd>Ctrl</kbd> <kbd>]</kbd></span>} />
      <SettingsRow title="切换中文和英文" control={<kbd>Shift</kbd>} />
      <SettingsRow title="拼音词库" detail="rime-ice（GPL-3.0），来源 github.com/iDvel/rime-ice" />
    </SettingsGroup>
  </>
}
