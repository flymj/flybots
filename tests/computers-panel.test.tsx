import { expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { ComputersPanel, computerState } from "../src/renderer/components/ComputersPanel.tsx"
import type { AppStatus, BotView, ServerStatus } from "../src/shared/model.ts"

const status = (over: Partial<AppStatus> = {}): AppStatus => ({ sidecar: { state: "running" }, login: "ok", dataDir: null, shortcut: { accelerator: "", state: "off" }, versions: { app: "0", sdk: "0", apiMajor: 1, apiRevision: 4 }, ...over })
const bot = (id: string, server: string): BotView => ({ id, kind: "voxloom", name: server, server, capabilities: null, removable: true })
const server = (over: Partial<ServerStatus>): ServerStatus => ({ sidecar: { state: "running" }, login: "ok", collaboration: true, ...over })
const render = (view: AppStatus | null, bots: BotView[]): string => renderToStaticMarkup(<ComputersPanel status={view} bots={bots} onChanged={async () => undefined} />)
const row = (html: string, id: string): string => html.split("<li").find((part) => part.includes(`data-computer="${id}"`))!

test("this computer is the main one until another is chosen", () => {
  const html = render(status({ servers: { s1: server({}) } }), [bot("s1", "devbox")])
  expect(row(html, "voxloom")).toContain("主电脑</span>")
  expect(row(html, "voxloom")).not.toContain("设为主电脑")
  expect(row(html, "s1")).toContain("设为主电脑…")
  expect(html).not.toContain("要在另一台电脑上接着用")
})

test("a chosen main computer is marked, says it stays, and explains how to join from elsewhere", () => {
  const html = render(status({ homeBotId: "s1", servers: { s1: server({ resident: true, collaboration: false, sidecar: { state: "attached", remote: "devbox" } }) } }), [bot("s1", "devbox")])
  expect(row(html, "s1")).toContain("主电脑</span>")
  expect(row(html, "s1")).toContain("常驻")
  expect(row(html, "s1")).toContain("已连接")
  expect(row(html, "s1")).not.toContain("开启 Agent 协作")
  expect(row(html, "voxloom")).toContain("设为主电脑")
  expect(html).toContain("要在另一台电脑上接着用")
})

test("a problem shows its reason and a way on", () => {
  const html = render(status({ servers: { s1: server({ sidecar: { state: "failed", remote: "devbox", reason: "Host is down" } }) } }), [bot("s1", "devbox")])
  expect(row(html, "s1")).toContain("连接失败")
  expect(row(html, "s1")).toContain("Host is down")
  expect(row(html, "s1")).toContain("重新连接")
  expect(computerState({ state: "starting", remote: "devbox", reason: "restarting after: The connection dropped" })).toEqual({ tone: "busy", text: "正在重新连接…", detail: "The connection dropped" })
  expect(render(null, [])).toContain("正在读取")
})
