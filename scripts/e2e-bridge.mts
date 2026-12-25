// The e2e smoke script's check that the page's bridge (`window.flybots`) hands the page no origin, token or key. Plain erasable TypeScript so
// the script (run by Node) and tests/e2e-bridge.test.ts (run by Bun) share it.
//
// A name test alone (`/origin|token|key/`) cannot tell a method that SENDS a value the user typed from one that RETURNS a credential, so the
// check is two explicit rules:
//  1. every member of the bridge is a plain method: a data property or a getter could carry a value (an origin, a token, a key);
//  2. a method whose name contains one of the words is allowed only if it is on ALLOWED_SECRET_WORD_METHODS below, each with the reason it is safe.
//     A new method with such a name fails until someone reads what it returns and adds it here with a justification.
// What this cannot see: a method with an innocent name that returns a credential. That is held by the typed IPC surface (src/shared/ipc.ts:
// every answer is a projection with no origin, token or key, tested per channel) and the preload test, not by this script.

export const SECRET_WORDS = /origin|token|key/iu

/** Methods of the bridge whose names contain origin, token or key, and why each is not a leak. */
export const ALLOWED_SECRET_WORD_METHODS: Readonly<Record<string, string>> = {
  rotateProviderKey: "main window only: sends the new API key the user typed for an existing provider to the main process (providers.rotateKey). It takes a key; it returns the provider list, never a key.",
  rotateImagegenProviderKey: "main window only: triggers the main-process secure-input window to rotate an imagegen provider's API key (imagegen.rotateKey). It never accepts or returns a key over IPC.",
  changeVoiceKey: "main window only: opens the main-process secure-input window for a realtime voice provider's API key (voice.key). It takes the provider's id; it never accepts or returns a key.",
}

export interface BridgeMember { name: string; /** `typeof` the property's value; "accessor" for a getter or setter (its value is not read). */ type: string }

/** Describes `target`'s own members without calling or reading any accessor: run inside the page. */
export function describeBridge(target: object): BridgeMember[] {
  return Object.getOwnPropertyNames(target).sort().map((name) => {
    const descriptor = Object.getOwnPropertyDescriptor(target, name)!
    return { name, type: descriptor.get !== undefined || descriptor.set !== undefined ? "accessor" : typeof descriptor.value }
  })
}

/** What is wrong with the bridge; empty when it exposes no origin, token or key. */
export function bridgeProblems(members: readonly BridgeMember[]): string[] {
  const problems: string[] = []
  for (const member of members) {
    if (member.type !== "function") problems.push(`${member.name} is a ${member.type}, not a method: a value or getter on the bridge could carry an origin, token or key`)
    else if (SECRET_WORDS.test(member.name) && !Object.hasOwn(ALLOWED_SECRET_WORD_METHODS, member.name)) problems.push(`${member.name} has origin, token or key in its name and is not on the reviewed allowlist (scripts/e2e-bridge.mts)`)
  }
  return problems
}
