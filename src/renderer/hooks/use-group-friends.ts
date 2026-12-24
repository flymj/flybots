import { useEffect, useState } from "react"

export interface GroupFriends { /** Where their contact is; a group must live there to take them in. */ homeBotId: string; friends: { contactId: string; name: string }[] }

/** The people who can be brought into a new group, read when the dialog opens; null until then. */
export function useGroupFriends(open: boolean): GroupFriends | null {
  const [friends, setFriends] = useState<GroupFriends | null>(null)
  useEffect(() => {
    if (!open) { setFriends(null); return }
    let current = true
    void window.flybots.listContacts().then((result) => {
      if (current && result.ok) setFriends({ homeBotId: result.value.homeBotId, friends: result.value.contacts.filter((row) => row.state === "active").map(({ contactId, name }) => ({ contactId, name })) })
    })
    return () => { current = false }
  }, [open])
  return friends
}
