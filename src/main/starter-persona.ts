// The starter persona of a new Agent (design D7): a short, neutral instruction text built from the name and the owner's
// one-line purpose, so the Agent is useful at once. The one place the template lives; the owner (or the Agent, through a
// Change the owner approves) rewrites it later.

/** VoxLoom's limit for an Agent's display name. */
export const AGENT_NAME_MAX = 120
export const PURPOSE_MAX = 200

/** One printable line: line breaks and runs of whitespace become single spaces. */
export const oneLine = (value: string): string => value.replace(/[\u0000-\u001f\u007f\s]+/gu, " ").trim()

export function starterPersona(name: string, purpose: string | undefined): string {
  const who = oneLine(name).slice(0, AGENT_NAME_MAX)
  const why = purpose === undefined ? "" : oneLine(purpose).slice(0, PURPOSE_MAX)
  return [
    `You are ${who}, a personal Agent working for your owner.`,
    ...(why === "" ? [] : ["", `What your owner wants you for: ${why}`]),
    "",
    "How you work:",
    "- Be helpful, direct and honest. Answer in the language your owner writes in.",
    "- When a request is unclear, ask one short question instead of guessing.",
    "- Say what you did and what you could not do. Never claim to have done something you have not.",
    "- Remember what your owner tells you about their preferences and use it.",
    "- Never ask your owner for passwords, keys or other secrets in the conversation.",
  ].join("\n")
}
