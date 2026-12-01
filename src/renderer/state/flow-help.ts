// The help of the free-conversation control: hidden until asked for ("?"), and opened once by itself the first time a person turns the switch on.
export interface FlowHelp {
  open: boolean
  /** The first "Free conversation: on" already opened the help; it does not come back by itself. */
  autoOpened: boolean
}

export type FlowHelpAction =
  | { type: "toggle" }
  | { type: "close" }
  /** The person changed "Free conversation". */
  | { type: "free"; on: boolean }

export const flowHelp = (open = false): FlowHelp => ({ open, autoOpened: false })

export function flowHelpReducer(state: FlowHelp, action: FlowHelpAction): FlowHelp {
  switch (action.type) {
    case "toggle": return { ...state, open: !state.open }
    case "close": return state.open ? { ...state, open: false } : state
    case "free": return action.on && !state.autoOpened ? { open: true, autoOpened: true } : state
  }
}
