import type { BuiltinImePlan } from "./types";

/** The person's fuzzy-syllable choice: a preset name (off, common, all) or an array of rule ids. */
export const PINYIN_FUZZY_STORAGE_KEY = "flybots.web-ime.pinyin-fuzzy.v1";

/** Storage can be unavailable (private windows, blocked site data); the host default applies then. */
export function readPinyinFuzzyChoice(): string[] | null {
	try {
		const raw = window.localStorage.getItem(PINYIN_FUZZY_STORAGE_KEY);
		if (raw === null) return null;
		if (!raw.startsWith("[")) return raw.trim() ? [raw.trim()] : null;
		const parsed: unknown = JSON.parse(raw);
		return Array.isArray(parsed) && parsed.every((item) => typeof item === "string") ? parsed : null;
	} catch {
		return null;
	}
}

const listeners = new Set<() => void>();

/** Notified after every write from this page, so the IME applies a settings change immediately. */
export function subscribePinyinFuzzy(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

export function writePinyinFuzzyChoice(value: string | string[]): void {
	try {
		window.localStorage.setItem(PINYIN_FUZZY_STORAGE_KEY, typeof value === "string" ? value : JSON.stringify(value));
	} catch {
		// Best effort: the choice simply is not remembered (it still applies to this page).
	}
	for (const listener of [...listeners]) listener();
}

/**
 * The remembered choice, else the host default, else none. The result is a list of
 * preset names and/or rule ids; the IME core parses it (unknown ids are dropped).
 */
export function resolvePinyinFuzzy(plan: Pick<BuiltinImePlan, "pinyinFuzzyDefault">): string[] {
	return readPinyinFuzzyChoice() ?? [...(plan.pinyinFuzzyDefault ?? [])];
}
