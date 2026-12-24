import { useEffect, useState } from "react"

/** How many people wait for an answer to their friend request: the number beside 联系人. */
export function useFriendRequests(): number {
  const [waiting, setWaiting] = useState(0)
  useEffect(() => {
    let revision = 0
    const read = async () => {
      const token = ++revision
      const result = await window.flybots.friends()
      if (token === revision && result.ok) setWaiting(result.value.requests.filter((request) => request.direction === "in" && request.state === "pending").length)
    }
    void read()
    const cancel = window.flybots.onAccountChanged((hint) => { if (hint.kind === "friends" || hint.kind === "reset") void read() })
    return () => { revision++; cancel() }
  }, [])
  return waiting
}
