import { useEffect, useState } from "react"
import type { ContactRowView } from "../../shared/contacts.ts"

export interface Friends {
  /** Where the friends are kept; a group must live there to take them in. Null: not read yet. */
  homeBotId: string | null
  friends: ContactRowView[]
  /** The friend each private chat is with, by group id. */
  chats: ReadonlyMap<string, string>
  /** How many requests and invitations wait for an answer: the number beside 联系人. */
  waiting: number
}
const NONE: Friends = { homeBotId: null, friends: [], chats: new Map(), waiting: 0 }

/** This person's friends, and what waits for their answer. */
export function useFriends(): Friends {
  const [state, setState] = useState(NONE)
  useEffect(() => {
    let revision = 0
    const read = async () => {
      const token = ++revision
      const [contacts, requests, invites] = await Promise.all([window.flybots.listContacts(), window.flybots.friends(), window.flybots.contactGroupInvites()])
      if (token !== revision) return
      setState((before) => {
        const rows = contacts.ok ? contacts.value.contacts : []
        const friends = contacts.ok ? rows.filter((row) => row.state === "active") : before.friends
        return {
          homeBotId: contacts.ok ? contacts.value.homeBotId : before.homeBotId,
          friends,
          chats: new Map(friends.flatMap((row) => row.dmGroupId === undefined ? [] : [[row.dmGroupId, row.name] as const])),
          waiting: rows.filter((row) => row.state === "pending_in").length
            + (requests.ok ? requests.value.requests.filter((request) => request.direction === "in" && request.state === "pending").length : 0)
            + (invites.ok ? invites.value.invites.filter((invite) => invite.direction === "in" && invite.state === "pending").length : 0),
        }
      })
    }
    void read()
    const cancel = window.flybots.onAccountChanged((hint) => { if (hint.kind === "friends" || hint.kind === "contacts" || hint.kind === "groups" || hint.kind === "reset") void read() })
    return () => { revision++; cancel() }
  }, [])
  return state
}
