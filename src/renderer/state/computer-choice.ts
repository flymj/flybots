import { MAIN_COMPUTER, THIS_COMPUTER_CHOICE, type ComputersView } from "../../shared/model.ts"

export interface ComputerOption { value: string; label: string }
export interface ComputerChoice { value: string; options: ComputerOption[]; /** Why the next message will not work where one might expect. */ note: string | null }

/** The computers offered in a chat with the main computer's Agents; null when there is only one to be on. */
export function computerChoice(view: ComputersView | undefined, mainName: string): ComputerChoice | null {
  if (view === undefined || !view.supported) return null
  const others = view.computers.filter(({ id }) => id !== view.selfId)
  const shared = view.self.state === "connecting" || view.self.state === "connected"
  if (others.length === 0 && !shared) return null
  const main = { value: MAIN_COMPUTER, label: `主电脑（${mainName}）` }
  const offline = (connected: boolean) => connected ? "" : "（未连接）"
  // Not shared, this computer cannot be worked on: being here then means working on the main one, and that is what is offered.
  const options = [
    ...(shared ? [{ value: THIS_COMPUTER_CHOICE, label: `这台电脑${offline(view.self.state === "connected")}` }] : []),
    ...(view.self.state === "main" ? [{ value: MAIN_COMPUTER, label: "这台电脑（主电脑）" }] : [main]),
    ...others.map(({ id, name, connected }) => ({ value: id, label: `${name}${offline(connected)}` })),
  ]
  const known = options.some(({ value }) => value === view.choice)
  const value = view.choice === THIS_COMPUTER_CHOICE ? (shared ? THIS_COMPUTER_CHOICE : MAIN_COMPUTER) : known ? view.choice : MAIN_COMPUTER
  const target = value === THIS_COMPUTER_CHOICE ? view.computers.find(({ id }) => id === view.selfId) ?? { connected: false } : value === MAIN_COMPUTER ? null : view.computers.find(({ id }) => id === value)
  const note = target != null && !target.connected ? "这台电脑现在没有连上主电脑，Agent 暂时操作不了它。" : null
  return { value, options, note }
}
