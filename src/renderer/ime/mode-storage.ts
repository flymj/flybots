import type { WebImeSchemeId } from "./types";

/** The person's last IME choice: which scheme (null = off) and the Shift 中/英 state. */
export type WebImeMode = { scheme: WebImeSchemeId | null; latin: boolean };

export const WEB_IME_MODE_STORAGE_KEY = "flybots.web-ime.mode.v1";

export function parseWebImeMode(raw: string | null): WebImeMode | null {
	if (!raw) return null;
	try {
		const value = JSON.parse(raw) as { scheme?: unknown; latin?: unknown };
		const scheme = value.scheme === "pinyin" || value.scheme === "wubi86" ? value.scheme : value.scheme === null ? null : undefined;
		if (scheme === undefined || typeof value.latin !== "boolean") return null;
		return { scheme, latin: scheme !== null && value.latin };
	} catch {
		return null;
	}
}

/** Storage can be unavailable (private windows, blocked site data); the first-visit default applies then. */
export function readWebImeMode(): WebImeMode | null {
	try {
		return parseWebImeMode(window.localStorage.getItem(WEB_IME_MODE_STORAGE_KEY));
	} catch {
		return null;
	}
}

export function writeWebImeMode(mode: WebImeMode): void {
	try {
		window.localStorage.setItem(WEB_IME_MODE_STORAGE_KEY, JSON.stringify(mode));
	} catch {
		// Best effort: the mode simply is not remembered.
	}
}
