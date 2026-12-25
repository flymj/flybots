import { expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { AccountHostSection, SignInCode } from "../src/renderer/components/AccountPanel.tsx"
import { attachedState, ComputersPanel, computerState } from "../src/renderer/components/ComputersPanel.tsx"
import { ConversationHeader } from "../src/renderer/components/ConversationHeader.tsx"
import { computerChoice } from "../src/renderer/state/computer-choice.ts"
import type { AppStatus, BotView, ComputersView, ServerStatus } from "../src/shared/model.ts"

const status = (over: Partial<AppStatus> = {}): AppStatus => ({ sidecar: { state: "running" }, login: "ok", dataDir: null, shortcut: { accelerator: "", state: "off" }, versions: { app: "0", sdk: "0", apiMajor: 1, apiRevision: 4 }, ...over })
const bot = (id: string, server: string): BotView => ({ id, kind: "voxloom", name: server, server, capabilities: null, removable: true })
const server = (over: Partial<ServerStatus>): ServerStatus => ({ sidecar: { state: "running" }, login: "ok", collaboration: true, ...over })
const render = (view: AppStatus | null, bots: BotView[]): string => renderToStaticMarkup(<ComputersPanel status={view} bots={bots} onChanged={async () => undefined} />)
const row = (html: string, id: string): string => html.split("<li").find((part) => part.includes(`data-computer="${id}"`))!

test("this computer is the main one until another is chosen", () => {
  const html = render(status({ servers: { s1: server({}) } }), [bot("s1", "devbox")])
  expect(row(html, "voxloom")).toContain("主电脑</span>")
  // A computer added earlier keeps its row. Signing in starts with a code; an address and ssh are the other ways.
  expect(row(html, "s1")).toContain("移除")
  expect(html.match(/<form [^>]*aria-label="[^"]*"/gu)!.map((form) => form.split('aria-label="')[1])).toEqual(['用登录码登录"', '登录账号"', '用 SSH 登录"'])
  expect(html.indexOf("其他登录方式")).toBeGreaterThan(html.indexOf('aria-label="登录码"'))
  expect(html).not.toContain("<details class=\"computer-more\" open")
  expect(html).not.toContain("设为主电脑")
  expect(html).not.toContain("要在另一台电脑上接着用")
})

test("a chosen main computer is marked, says it stays, and explains how to join from elsewhere", () => {
  const html = render(status({ homeBotId: "s1", servers: { s1: server({ resident: true, collaboration: false, sidecar: { state: "attached", remote: "devbox" } }) } }), [bot("s1", "devbox")])
  expect(row(html, "s1")).toContain("主电脑</span>")
  expect(row(html, "s1")).toContain("常驻")
  expect(row(html, "s1")).toContain("已连接")
  expect(row(html, "s1")).not.toContain("开启 Agent 协作")
  expect(html).not.toContain("<form")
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

type Listed = ComputersView["computers"][number]
const listed = (over: Pick<Listed, "id" | "name" | "platform" | "connected"> & Partial<Listed>): Listed => ({ access: true, signedIn: false, lastSeenAt: 0, ...over })
const view = (over: Partial<ComputersView> = {}): ComputersView => ({ supported: true, self: { state: "off" }, computers: [], choice: "self", current: null, ...over })
const withMain = (computers: ComputersView): string => render(status({ homeBotId: "s1", computers, servers: { s1: server({ resident: true, sidecar: { state: "attached", remote: "devbox" } }) } }), [bot("s1", "devbox")])

test("this computer is offered to the main one's Agents, and the others that are connected are listed", () => {
  const off = withMain(view())
  expect(row(off, "voxloom")).toContain("Agent 不能操作这台电脑")
  expect(row(off, "voxloom")).toContain("允许 Agent 操作…")
  expect(off).not.toContain("其他登录过的电脑")
  const on = withMain(view({ self: { state: "connected" }, selfId: "pc-a", computers: [listed({ id: "pc-a", name: "Laptop", platform: "linux", connected: true }), listed({ id: "pc-b", name: "Studio", platform: "darwin", connected: false })] }))
  expect(row(on, "voxloom")).toContain("Agent 可以操作这台电脑")
  expect(row(on, "voxloom")).toContain("停止操作")
  expect(on).toContain('data-attached="pc-b"')
  expect(on).toContain("macOS")
  expect(on).toContain('aria-label="移除 Studio"')
  expect(withMain(view({ computers: [listed({ id: "pc-b", name: "Studio", platform: "darwin", connected: true })] }))).not.toContain("移除 Studio")
  expect(on).not.toContain('data-attached="pc-a"')
  expect(row(withMain(view({ self: { state: "main" } })), "voxloom")).not.toContain("Agent")
  expect(withMain(view({ supported: false }))).toContain("引擎版本较旧")
  // Without a main computer elsewhere there is nothing to allow.
  expect(render(status({ computers: view() }), [])).not.toContain("允许 Agent 操作")
})

test("the chat offers the computers there are, and says when the one in use is away", () => {
  const studio = listed({ id: "pc-b", name: "Studio", platform: "darwin", connected: false }), self = listed({ id: "pc-a", name: "Laptop", platform: "linux", connected: true })
  expect(computerChoice(undefined, "devbox")).toBeNull()
  expect(computerChoice(view(), "devbox")).toBeNull()
  expect(computerChoice(view({ supported: false, computers: [studio] }), "devbox")).toBeNull()
  // This computer is not shared: being on it means the main one does the work, and it says so.
  expect(computerChoice(view({ computers: [studio] }), "devbox")).toEqual({ value: "main", options: [{ value: "main", label: "主电脑（devbox）" }, { value: "pc-b", label: "Studio（未连接）" }], note: null })
  const shared = view({ self: { state: "connected" }, selfId: "pc-a", computers: [self, studio] })
  expect(computerChoice(shared, "devbox")).toMatchObject({ value: "self", options: [{ value: "self", label: "这台电脑" }, { value: "main" }, { value: "pc-b" }], note: null })
  expect(computerChoice({ ...shared, choice: "pc-b" }, "devbox")!.note).toContain("没有连上")
  expect(computerChoice({ ...shared, choice: "pc-gone" }, "devbox")!.value).toBe("main")
  const choice = computerChoice({ ...shared, choice: "pc-b" }, "devbox")!
  const html = renderToStaticMarkup(<ConversationHeader agentName="Ann" computer={{ choice, busy: false, onPick: () => undefined }} />)
  expect(html).toContain('aria-label="当前电脑"')
  expect(html).toContain("is-away")
})

test("signed in, every computer of the account is listed, greyed when it is offline", () => {
  const id = "home-x"
  const html = render(status({ homeBotId: id, account: { botId: id, origin: "https://bots.example.com", serverName: "Studio", username: "ann" }, servers: { [id]: server({ resident: true, collaboration: false, sidecar: { state: "attached", remote: "bots.example.com" } }) },
    computers: view({ selfId: "pc-a", computers: [listed({ id: "pc-a", name: "Laptop", platform: "linux", connected: false, access: false, signedIn: true }), listed({ id: "pc-b", name: "Office", platform: "darwin", connected: false, signedIn: true }), listed({ id: "pc-c", name: "Home", platform: "darwin", connected: true, signedIn: true })] }) }), [bot(id, "bots.example.com")])
  expect(row(html, id)).toContain("ann · bots.example.com")
  expect(row(html, id)).toContain("退出登录")
  expect(row(html, "voxloom")).toContain("允许 Agent 操作…")
  const listedRow = (pc: string) => html.split("<li").find((part) => part.includes(`data-attached="${pc}"`))!
  expect(listedRow("pc-b")).toContain("is-offline")
  expect(listedRow("pc-c")).not.toContain("is-offline")
  // One that signed in can be signed out from here, also while it is online.
  expect(listedRow("pc-c")).toContain('aria-label="移除 Home"')
  expect(html).not.toContain('data-attached="pc-a"')
  expect(html).not.toContain('aria-label="登录账号"')
  // Every signed-in computer can let the next one in.
  expect(html).toContain("显示登录码")
  // Its address may have changed: signing in again is offered, without signing out first.
  const away = render(status({ homeBotId: id, account: { botId: id, origin: "http://10.0.0.5:47825", serverName: "Studio", username: "ann" }, servers: { [id]: server({ resident: true, collaboration: false, sidecar: { state: "starting", reason: "连不上 10.0.0.5:47825。", remote: "10.0.0.5:47825" } }) } }), [bot(id, "10.0.0.5:47825")])
  expect(away).toContain("服务器换了地址时")
  expect(away).toMatch(/<details class="computer-more" open="">/u)
  expect(html).not.toContain("让其他电脑登录这台电脑")
  // The main computer lists them too.
  expect(render(status({ computers: view({ self: { state: "main" }, computers: [listed({ id: "pc-b", name: "Office", platform: "darwin", connected: true })] }) }), [])).toContain('data-attached="pc-b"')
  const pc = listed({ id: "pc-b", name: "Office", platform: "darwin", connected: false, lastSeenAt: 1_000 })
  expect(attachedState(pc, 1_000 + 5 * 60_000).text).toBe("不在线，5 分钟前在线")
  expect(attachedState(pc, 1_000 + 50 * 3_600_000).text).toBe("不在线，2 天前在线")
  expect(attachedState({ ...pc, access: false }).text).toContain("没有允许")
  expect(attachedState({ ...pc, connected: true }).tone).toBe("ok")
})

test("without an account there is a form for one, with the server this build names", () => {
  const html = render(status({ defaultAccountServer: "https://bots.example.com" }), [])
  expect(html).toContain('aria-label="登录账号"')
  expect(html).toContain('value="https://bots.example.com"')
  expect(html).toContain("<details class=\"computer-more\" open")
  expect(html).not.toContain('type="password"')
  const act = async () => true, onProblem = () => undefined
  const closed = renderToStaticMarkup(<AccountHostSection busy={false} act={act} onProblem={onProblem} initial={{ origin: null, port: 47825, suggested: "http://192.168.1.20:47825" }} />)
  expect(closed).toContain("开放登录…")
  expect(closed).toContain('value="http://192.168.1.20:47825"')
  const open = renderToStaticMarkup(<AccountHostSection busy={false} act={act} onProblem={onProblem} initial={{ origin: "https://bots.example.com", port: 47825, username: "owner", restartNeeded: true, notListening: true }} />)
  for (const text of ["owner", "设置登录密码…", "停止开放", "请重新启动它", "登录服务没有启动", "显示登录码"]) expect(open).toContain(text)
  expect(open).not.toContain("网络地址变了")
  const moved = renderToStaticMarkup(<AccountHostSection busy={false} act={act} onProblem={onProblem} initial={{ origin: "http://192.168.1.20:47825", port: 47825, moved: true, suggested: "http://192.168.1.31:47825" }} />)
  expect(moved).toContain("换成 http://192.168.1.31:47825…")
})

test("a sign-in code is shown with what to do on a phone and on a computer, and says who used it", () => {
  const act = async () => true, view = { code: "R2M0-2501-081G-819F", expiresAt: Date.now() + 600_000, qrPixels: { size: 1, data: new Uint8ClampedArray(4) } }
  const shown = renderToStaticMarkup(<SignInCode busy={false} act={act} initial={view} />)
  for (const text of ["R2M0-2501-081G-819F", "<canvas", "Scan code", "只能用一次"]) expect(shown).toContain(text)
  const used = renderToStaticMarkup(<SignInCode busy={false} act={act} initial={view} initialState={{ state: "used", computer: "我的 iPhone" }} />)
  expect(used).toContain("“我的 iPhone”已登录。")
  expect(used).not.toContain("R2M0")
  expect(renderToStaticMarkup(<SignInCode busy={false} act={act} initial={view} initialState={{ state: "ended" }} />)).toContain("换一个登录码")
})

test("operating apps and the browser has its own switch, with the missing permission and the missing programs in words", () => {
  const tools = (desktopTools: AppStatus["desktopTools"]): string => render(status(desktopTools === undefined ? {} : { desktopTools }), [])
  expect(tools(undefined)).not.toContain("操作应用和浏览器")
  expect(tools({ state: "off" })).toContain("开启…")
  expect(tools({ state: "on" })).toContain("关闭</button>")
  expect(tools({ state: "on" })).not.toContain("重新授权")
  expect(tools({ state: "on", needsPermission: true })).toContain("辅助功能")
  expect(tools({ state: "on", needsPermission: true })).toContain("重新授权</button>")
  const missing = tools({ state: "missing" })
  expect(missing).toContain("没有附带所需的组件")
  expect(missing.split("data-desktop-tools")[1]!.split("</li>")[0]).not.toContain("<button")
})
