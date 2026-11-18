// Parity copy of shared/ime-policy.ts: the webview cannot import the repo-root
// shared module across the aerie-desktop package boundary; slash-policy.test.ts
// pins the two implementations together.

/** Aerie host policy: slash-prefixed command tokens bypass local IME composition. */
export function isSlashCommandContext(value: string, caret: number): boolean {
	const prefix = value.slice(0, caret)
	const token = prefix.slice(Math.max(prefix.lastIndexOf("\n"), prefix.lastIndexOf(" ")) + 1)
	return token.startsWith("/")
}
