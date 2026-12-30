import { expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { ImportAgentDialog } from "../src/renderer/components/ImportAgentDialog.tsx"
import type { BotView } from "../src/shared/model.ts"

const bot = { id: "voxloom", name: "Work", capabilities: { bundles: true } } as BotView
const noop = () => undefined
const props = { open: true, bot, onClose: noop, onChooseLocalBundle: noop, onRemoteImported: noop }

test("the import dialog starts with clipboard and file, keeping manual addresses secondary and keys in secure input", () => {
  const html = renderToStaticMarkup(<ImportAgentDialog {...props} onOpenContacts={noop} />)
  expect(html.match(/role="tab"/gu)).toHaveLength(3)
  expect(html).toContain("远程 A2A")
  expect(html).toContain("Qoder 云端")
  expect(html).toContain("本地副本")
  expect(html).toContain("读取并导入")
  expect(html).toContain("从剪贴板读取")
  expect(html).toContain("打开 .a2a.json 文件…")
  expect(html).toMatch(/<details[^>]*><summary>更多导入方式（旧版文件 \/ 手动地址）<\/summary>/u)
  expect(html).not.toMatch(/<details[^>]+open/u)
  expect(html).not.toContain("前往联系人配对")
  expect(html).toContain("允许访问此内网或局域网地址")
  expect(html).toContain("在独立的安全窗口中输入")
  expect(html).not.toContain('type="password"')
})

test("the import dialog is absent without a target or after closing", () => {
  expect(renderToStaticMarkup(<ImportAgentDialog {...props} open={false} />)).toBe("")
  expect(renderToStaticMarkup(<ImportAgentDialog {...props} bot={null} />)).toBe("")
})
