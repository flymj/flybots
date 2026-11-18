import type { ImeScheme } from "../../../vendor/ime-core/src/index.ts";
import type { WebImeMode } from "./mode-storage";

export type WebImeSchemeId = "pinyin" | "wubi86";

export type WebImeKey = {
	key: string;
	ctrlKey: boolean;
	shiftKey: boolean;
	metaKey: boolean;
	altKey: boolean;
	isComposing: boolean;
	keyCode: number;
	code?: string;
	repeat?: boolean;
};

export type WebImeContext = { text: string; caret: number; compositionAllowed?: boolean };

function isCycleChord(key: WebImeKey): boolean {
	// Linux inserts U+00A0 for Ctrl+Shift+Space, so the event is not a normal " ".
	const space = key.key === " " || key.key === "\u00a0" || key.key === "Spacebar" || key.code === "Space" || key.keyCode === 32 || key.keyCode === 160;
	const cycleAlias = (key.code === "BracketRight" || key.key === "]") && !key.shiftKey
		|| (key.code === "KeyI" || key.key.toLowerCase() === "i") && key.shiftKey;
	return key.ctrlKey && !key.metaKey && !key.altKey && (cycleAlias || space && key.shiftKey);
}

function isSpace(key: WebImeKey): boolean {
	return key.key === " " || key.key === "Spacebar" || key.code === "Space" || key.keyCode === 32;
}

/** Ctrl+Space: input method on/off. Chrome reports it as key "Process"/keyCode 229 once a scheme is active, so match by code too. */
function isPowerChord(key: WebImeKey): boolean {
	return isSpace(key) && key.ctrlKey && !key.shiftKey && !key.metaKey && !key.altKey;
}

/** Ctrl+`: switch scheme. Matched by physical code because the key value is "`" or a dead key depending on layout. */
function isSchemeChord(key: WebImeKey): boolean {
	return (key.code === "Backquote" || (key.code === undefined && key.key === "`")) && key.ctrlKey && !key.shiftKey && !key.metaKey && !key.altKey;
}

function pageDirection(key: WebImeKey): -1 | 1 | null {
	if (key.ctrlKey || key.metaKey || key.altKey || key.shiftKey) return null;
	if (key.key === "ArrowUp" || key.key === "PageUp") return -1;
	if (key.key === "ArrowDown" || key.key === "PageDown") return 1;
	return null;
}

export type WebImeKeyResult = { handled: boolean; commit?: string | undefined };

export type WebImeSnapshot = {
	active: boolean;
	latin: boolean;
	scheme: WebImeSchemeId | null;
	composing: boolean;
	preedit: string;
	/** Syllable-split preedit (`zhong'guo`) from smart pinyin; equals `preedit` for other schemes. Empty unless composing. */
	segmentedPreedit: string;
	/** Sentence mode: text already chosen for the leading part of the composition; "" when none. */
	committedText: string;
	candidates: readonly string[];
	activeIndex: number;
	pageIndex: number;
	hasPreviousPage: boolean;
	hasNextPage: boolean;
	/** Fuzzy-syllable rules the active scheme applies (empty for wubi or when off). */
	fuzzyRules: readonly string[];
	/** User learning of a smart pinyin scheme: whether a store is attached and how many entries it holds. */
	learning: { enabled: boolean; size: number };
	/** Whether the active smart pinyin scheme ranks sentences with the bigram language model. */
	bigram: boolean;
};

function learningOf(scheme: ImeScheme | null): { enabled: boolean; size: number } {
	const store = (scheme as { learning?: { size: number } | null } | null)?.learning;
	return store ? { enabled: true, size: store.size } : { enabled: false, size: 0 };
}

export type WebImeControllerOptions = {
	onChange?: (snapshot: WebImeSnapshot) => void;
	shouldStartComposition?: (text: string, caret: number) => boolean;
};

/**
 * Browser-side Wubi/Pinyin state machine. Ctrl+] and Ctrl+Shift+I cycle
 * enabled schemes and off; Ctrl+L or bare Shift toggles Chinese/English.
 * Mouse controls call the same cycle/toggleLatin actions. Previous Web aliases
 * (Ctrl+Space power, Ctrl+Backquote scheme, Ctrl+Shift+Space cycle) remain usable.
 * Keyboard handling belongs to the adapter so disabled or unfocused editors
 * leave system IME and browser shortcuts untouched.
 */
export class WebImeController {
	private scheme: ImeScheme | null = null;
	private active = false;
	private order: WebImeSchemeId[] = [];
	private schemeId: WebImeSchemeId | null = null;
	private latin = false;
	private lastSchemeId: WebImeSchemeId | null = null;
	private armedOnce = false;

	constructor(private readonly options: WebImeControllerOptions = {}) {}

	get hasScheme(): boolean {
		return this.scheme !== null;
	}

	get isActive(): boolean {
		return this.active;
	}

	setScheme(scheme: ImeScheme | null): void {
		const previous = this.scheme;
		this.scheme = scheme;
		if (!scheme) previous?.reset();
		this.emit();
	}

	/**
	 * Install the enabled scheme order. An early Ctrl+Space before config
	 * arrives stays on the first scheme. A remembered mode wins over the host
	 * default when its scheme is still enabled (or it was off).
	 */
	arm(order: readonly WebImeSchemeId[], startActive: boolean, remembered: WebImeMode | null = null): void {
		this.armedOnce = true;
		const earlyToggle = this.active && this.schemeId === null && order.length > 0;
		this.order = [...order];
		const restorable = remembered !== null && (remembered.scheme === null || order.includes(remembered.scheme));
		if (!earlyToggle && restorable) {
			this.scheme?.reset();
			this.scheme = null;
			this.schemeId = remembered.scheme;
			this.active = this.schemeId !== null;
			this.latin = this.active && remembered.latin;
		} else if (!earlyToggle) {
			this.scheme?.reset();
			this.scheme = null;
			this.schemeId = startActive ? (this.order[0] ?? null) : null;
			this.active = this.schemeId !== null;
		} else {
			this.schemeId = this.order[0] ?? null;
			this.active = this.schemeId !== null;
		}
		this.emit();
	}

	/** Back to dormant (the person turned the built-in IME off): no scheme, no order, nothing active. */
	disarm(): void {
		this.scheme?.reset();
		this.scheme = null;
		this.order = [];
		this.schemeId = null;
		this.lastSchemeId = null;
		this.active = false;
		this.latin = false;
		this.armedOnce = false;
		this.emit();
	}

	/** What a later page load should restore. */
	get mode(): WebImeMode {
		return { scheme: this.active ? this.schemeId : null, latin: this.active && this.latin };
	}

	toggle(): boolean {
		this.active = !this.active;
		this.latin = false;
		if (!this.active) this.scheme?.reset();
		this.emit();
		return this.active;
	}

	/** Bare Shift. Returns whether the press changed Chinese/English mode. */
	toggleLatin(): boolean {
		if (!this.active) return false;
		this.latin = !this.latin;
		if (this.latin) this.scheme?.reset();
		this.emit();
		return true;
	}

	/** Ctrl+Space: on/off. Turning on resumes the scheme used last, else the first. */
	private power(): void {
		this.scheme?.reset();
		this.latin = false;
		if (this.active) {
			this.lastSchemeId = this.schemeId;
			this.scheme = null;
			this.schemeId = null;
			this.active = false;
		} else {
			const resume = this.lastSchemeId && this.order.includes(this.lastSchemeId) ? this.lastSchemeId : null;
			this.schemeId = resume ?? this.order[0] ?? null;
			this.active = this.schemeId !== null;
			this.scheme = null;
		}
		this.emit();
	}

	/** Ctrl+`: next enabled scheme, wrapping; when off, turns on with the first scheme. */
	private switchScheme(): void {
		const index = this.active && this.schemeId !== null ? this.order.indexOf(this.schemeId) : -1;
		const next = index < 0 ? this.order[0] : this.order[(index + 1) % this.order.length];
		this.scheme?.reset();
		if (next !== this.schemeId) this.scheme = null;
		this.schemeId = next ?? null;
		this.active = this.schemeId !== null;
		this.latin = false;
		this.emit();
	}

	cycle(): void {
		if (this.schemeId !== null) this.lastSchemeId = this.schemeId;
		const index = this.schemeId === null ? -1 : this.order.indexOf(this.schemeId);
		const next = this.order[index + 1] ?? null;
		this.scheme?.reset();
		this.scheme = null;
		this.schemeId = next;
		this.active = next !== null;
		this.latin = false;
		this.emit();
	}

	/** Re-emit the snapshot after the scheme changed internally (for example fuzzy rules). */
	refresh(): void {
		this.emit();
	}

	reset(): void {
		this.scheme?.reset();
		this.emit();
	}

	snapshot(): WebImeSnapshot {
		const scheme = this.scheme;
		const composing = scheme?.isComposing() ?? false;
		return {
			active: this.active,
			latin: this.active && this.latin,
			scheme: this.active ? this.schemeId : null,
			composing,
			preedit: scheme?.preedit ?? "",
			segmentedPreedit: composing && scheme ? scheme.segmentedPreedit ?? scheme.preedit : "",
			committedText: composing && scheme ? scheme.committedText ?? "" : "",
			candidates: scheme?.candidates() ?? [],
			activeIndex: scheme?.activeIndex ?? 0,
			pageIndex: scheme?.pageIndex ?? 0,
			hasPreviousPage: scheme?.hasPreviousPage?.() ?? false,
			hasNextPage: scheme?.hasNextPage?.() ?? false,
			fuzzyRules: (scheme as { fuzzyRules?: readonly string[] } | null)?.fuzzyRules ?? [],
			learning: learningOf(scheme),
			bigram: Boolean((scheme as { bigram?: unknown } | null)?.bigram),
		};
	}

	feedKey(key: WebImeKey, context: WebImeContext): WebImeKeyResult {
		// Chrome reports this chord as an IME key (keyCode 229) once a scheme is active,
		// which previously skipped the cycle and left the adapter on Pinyin.
		if (isPowerChord(key) || isSchemeChord(key)) {
			if (key.repeat) return { handled: true };
			if (this.order.length > 0) {
				if (isPowerChord(key)) this.power();
				else this.switchScheme();
				return { handled: true };
			}
			// Settings disabled the built-in IME: leave the chord to the page. Before the
			// config arrives, remember the press so `arm` keeps the IME on.
			if (this.armedOnce) return { handled: false };
			this.toggle();
			return { handled: true };
		}
		if (isCycleChord(key)) {
			if (this.armedOnce && this.order.length === 0) return { handled: false };
			if (key.repeat) return { handled: true };
			if (this.order.length > 0) this.cycle();
			else this.toggle();
			return { handled: true };
		}
		if (key.ctrlKey && !key.shiftKey && !key.metaKey && !key.altKey && (key.key.toLowerCase() === "l" || key.code === "KeyL")) {
			if (context.compositionAllowed === false || key.isComposing || key.keyCode === 229 || !this.active) return { handled: false };
			if (!key.repeat) this.toggleLatin();
			return { handled: true };
		}
		const scheme = this.scheme;
		const paging = pageDirection(key);
		if (paging !== null && this.active && scheme && !this.latin && scheme.isComposing()) {
			scheme.movePage?.(paging);
			this.emit();
			return { handled: true };
		}
		if (key.isComposing || key.keyCode === 229) return { handled: false };
		if (!this.active || !scheme || this.latin) return { handled: false };
		if (key.ctrlKey || key.metaKey || key.altKey) return { handled: false };
		if (context.compositionAllowed === false) {
			if (scheme.isComposing()) {
				scheme.reset();
				this.emit();
			}
			return { handled: false };
		}
		if (scheme.isComposing()) {
			if (key.key === "Enter" && scheme.commitRaw) {
				const commit = scheme.commitRaw() ?? undefined;
				this.emit();
				return { handled: true, commit };
			}
			if (key.key === " " || key.key === "Enter") {
				if (scheme.candidates().length === 0) {
					scheme.reset();
					this.emit();
					return { handled: false };
				}
				const commit = scheme.select() ?? undefined;
				this.emit();
				return { handled: true, commit };
			}
			if (/^[1-9]$/.test(key.key)) {
				const commit = scheme.select(Number(key.key) - 1) ?? undefined;
				this.emit();
				return { handled: true, commit };
			}
			if (key.key === "Backspace") {
				const handled = scheme.backspace();
				if (handled) this.emit();
				return { handled };
			}
			if (key.key === "Escape") {
				scheme.reset();
				this.emit();
				return { handled: true };
			}
			if (key.key === "ArrowLeft" || key.key === "ArrowRight") {
				scheme.move(key.key === "ArrowLeft" ? -1 : 1);
				this.emit();
				return { handled: true };
			}
			if (key.key.length === 1) {
				if (scheme.accepts(key.key)) {
					const commit = scheme.press(key.key) ?? undefined;
					this.emit();
					return { handled: true, commit };
				}
				scheme.reset();
				this.emit();
				return { handled: false };
			}
			return { handled: false };
		}
		if (key.key.length === 1 && scheme.accepts(key.key)) {
			if (this.options.shouldStartComposition && !this.options.shouldStartComposition(context.text, context.caret)) {
				return { handled: false };
			}
			const commit = scheme.press(key.key) ?? undefined;
			this.emit();
			return { handled: true, commit };
		}
		return { handled: false };
	}

	private emit(): void {
		this.options.onChange?.(this.snapshot());
	}
}
